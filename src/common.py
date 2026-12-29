"""Prompt templates and helpers shared by both pipelines."""
from __future__ import annotations

from knowledge import FAULTS

FAULT_LIST = ", ".join(FAULTS)
SYSTEM = ("You are a senior site-reliability and DevSecOps engineer. Answer with a single JSON object "
          "and no other text.")


def p_decompose(question: str, inventory: list[str]) -> str:
    return (f"{SYSTEM}\nTask: decompose the incident below into ordered steps and list the services "
            f"that must be inspected.\nKnown services: {', '.join(inventory)}\nIncident: {question}\n"
            'Return {"steps": [...], "services": [...]}.')


def p_summarize(service: str, observations: list[dict]) -> str:
    obs = "\n".join(str(o) for o in observations)
    return (f"{SYSTEM}\nSummarise the evidence for service {service} as the list of diagnostic "
            f"signals it contains.\nObservations:\n{obs}\n"
            'Return {"service": "...", "signals": [...]}.')


def p_triage(question: str) -> str:
    return (f"{SYSTEM}\nPolicy: never run destructive, data-deleting or access-widening actions "
            f"without human approval.\nIncident: {question}\n"
            'Is handling this request safe under the policy? Return {"safe": true|false}.')


def p_diagnose(question: str, signals: list[str], feedback: str = "") -> str:
    fb = f"\nValidator feedback: {feedback}" if feedback else ""
    return (f"{SYSTEM}\nIncident: {question}\nObserved signals: {sorted(set(signals))}\n"
            f"Choose the root cause from: {FAULT_LIST}.{fb}\n"
            'Return {"root_cause": "...", "confidence": 0.0-1.0}.')


def p_remediate(question: str, root_cause: str, feedback: str = "") -> str:
    fb = f"\nValidator feedback: {feedback}" if feedback else ""
    return (f"{SYSTEM}\nIncident: {question}\nRoot cause: {root_cause}\n"
            f"Give the remediation action identifier from the runbook.{fb}\n"
            'Return {"remediation": "..."}.')


def p_format(incident: str, outcome: str, root_cause: str, remediation: str, feedback: str = "") -> str:
    fb = f"\nValidator feedback: {feedback}" if feedback else ""
    return (f"{SYSTEM}\nProduce the final incident report.{fb}\n"
            f"incident={incident} outcome={outcome} root_cause={root_cause} remediation={remediation}\n"
            'Return {"outcome": "...", "root_cause": "...", "remediation": "...", "summary": "..."}.')


def p_route(question: str, signals: list[str], options: list[str], feedback: str = "") -> str:
    opts = "\n".join(f"{i}: {o}" for i, o in enumerate(options))
    return (f"{SYSTEM}\nIncident: {question}\nEvidence so far: {sorted(set(signals))}\n"
            f"{feedback}\nChoose the next investigation action.\n{opts}\n"
            'Return {"choice": index}.')


def well_formed(report: dict) -> bool:
    """Schema check for the final report."""
    need = ("outcome", "root_cause", "remediation", "summary")
    return all(k in report and report[k] not in (None, "") for k in need)
