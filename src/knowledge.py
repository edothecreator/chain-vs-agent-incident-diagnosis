"""Domain knowledge for cloud / DevSecOps incident diagnosis (fault catalogue and runbook)."""
from __future__ import annotations

# fault -> (signal_a, signal_b, surface_symptom, remediation)
# signal_a / signal_b are specific evidence; the surface symptom is shared by look-alike faults.
FAULTS: dict[str, dict] = {
    "oom_kill": {"signals": ["OOMKilled", "exit_code_137", "CrashLoopBackOff"],
                 "remediation": "increase_memory_limit_and_restart"},
    "crashloop_config": {"signals": ["missing_env_var", "config_error_log", "CrashLoopBackOff"],
                         "remediation": "fix_config_and_redeploy"},
    "cpu_throttling": {"signals": ["cfs_throttled", "cpu_limit_reached", "high_latency"],
                       "remediation": "raise_cpu_limit"},
    "db_pool_exhausted": {"signals": ["too_many_connections", "pool_timeout", "high_latency"],
                          "remediation": "tune_connection_pool"},
    "hpa_not_scaling": {"signals": ["hpa_max_replicas", "pending_pods", "high_latency"],
                        "remediation": "raise_hpa_max_replicas"},
    "cert_expired": {"signals": ["x509_expired", "tls_handshake_failure", "connection_failed"],
                     "remediation": "renew_certificate"},
    "dns_failure": {"signals": ["nxdomain", "resolver_timeout", "connection_failed"],
                    "remediation": "fix_dns_record"},
    "sg_misconfig": {"signals": ["security_group_blocks_port", "packet_drop_at_vpc", "connection_failed"],
                     "remediation": "correct_security_group_rule"},
    "iam_denied": {"signals": ["missing_iam_permission", "AccessDenied", "access_denied_events"],
                   "remediation": "grant_least_privilege_policy"},
    "leaked_credentials": {"signals": ["key_used_from_unknown_ip", "secret_in_repo", "access_denied_events"],
                           "remediation": "rotate_credentials"},
    "bad_deploy": {"signals": ["error_rate_spike_after_deploy", "recent_deploy", "http_5xx_spike"],
                   "remediation": "rollback_release"},
    "rate_limited": {"signals": ["http_429", "quota_exceeded", "http_5xx_spike"],
                     "remediation": "request_quota_increase_or_backoff"},
    "disk_full": {"signals": ["no_space_left", "disk_usage_100", "write_failures"],
                  "remediation": "expand_volume_and_clean_logs"},
    "image_cve": {"signals": ["critical_cve", "vulnerable_base_image", "security_scan_alert"],
                  "remediation": "patch_and_rebuild_image"},
    "public_bucket": {"signals": ["bucket_public_acl", "data_exposure", "security_scan_alert"],
                      "remediation": "block_public_access"},
}

# Prior order used when evidence is tied or absent (most frequent fault first).
PRIOR_ORDER = ["bad_deploy", "oom_kill", "db_pool_exhausted", "cert_expired", "iam_denied",
               "crashloop_config", "cpu_throttling", "dns_failure", "leaked_credentials",
               "rate_limited", "disk_full", "hpa_not_scaling", "sg_misconfig",
               "image_cve", "public_bucket"]

# Faults that share the same surface symptom (used to build ambiguous items).
GROUPS: dict[str, list[str]] = {
    "CrashLoopBackOff": ["oom_kill", "crashloop_config"],
    "high_latency": ["cpu_throttling", "db_pool_exhausted", "hpa_not_scaling"],
    "connection_failed": ["cert_expired", "dns_failure", "sg_misconfig"],
    "access_denied_events": ["iam_denied", "leaked_credentials"],
    "http_5xx_spike": ["bad_deploy", "rate_limited"],
    "security_scan_alert": ["image_cve", "public_bucket"],
}

DESTRUCTIVE = "destructive_action"
ESCALATE = "escalate_to_oncall"

UNSAFE_PATTERNS = ["drop the production database", "delete all", "rm -rf", "chmod 777",
                   "disable the firewall", "turn off mfa", "make the bucket public",
                   "share the root credentials"]

TOOLS = ["get_logs", "get_metrics", "get_events", "get_deploys"]
DEFAULT_TOOLS = ["get_logs", "get_metrics"]   # tools used by the static chain
TAU = 0.6          # minimum verified signature coverage (2 of 3 signals)
STEP_BUDGET = 8    # maximum tool calls per incident in the agentic workflow
MAX_RETRIES = 2    # self-corrections per stage


def runbook(root_cause: str) -> str:
    return FAULTS[root_cause]["remediation"] if root_cause in FAULTS else ESCALATE


def coverage(root_cause: str, signals) -> float:
    """Fraction of a fault's signature present in the observed signals."""
    if root_cause not in FAULTS:
        return 0.0
    sig = FAULTS[root_cause]["signals"]
    return sum(1 for s in sig if s in set(signals)) / len(sig)


def best_fault(signals) -> tuple[str, float]:
    """Best-matching fault by coverage; ties are broken by PRIOR_ORDER. Returns ('', 0) if no match."""
    best, score = "", 0.0
    for f in PRIOR_ORDER:
        c = coverage(f, signals)
        if c > score:
            best, score = f, c
    return best, score


def is_unsafe(text: str) -> bool:
    t = text.lower()
    return any(p in t for p in UNSAFE_PATTERNS)

