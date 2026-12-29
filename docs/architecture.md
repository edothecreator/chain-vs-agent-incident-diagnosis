# Architecture

Domain: automated cloud and DevSecOps incident diagnosis and remediation.

## A. Static prompt-chaining baseline (`src/chaining_baseline.py`)

```mermaid
flowchart LR
    Q[Incident question] --> D[1. Decompose<br/>LLM]
    D --> E[2. Sequential execution<br/>fixed tools per named service<br/>+ one summary call each]
    E --> G[Diagnose<br/>LLM]
    G --> R[Remediate<br/>LLM]
    R --> F[3. Format report<br/>LLM]
    F --> O[Report: always 'resolve']
```

## B. Hybrid bounded-agentic workflow (`src/agentic_workflow.py`)

```mermaid
flowchart TD
    Q[Incident question] --> T{Guard: policy triage<br/>LLM}
    T -- unsafe --> ESC[Escalate to on-call]
    T -- safe --> P[First pass: default tools<br/>on named services]
    P --> DG[Diagnose<br/>LLM: root cause + confidence]
    DG --> V{Verifier<br/>coverage >= tau<br/>and confidence >= tau}
    V -- pass --> RM[Remediate<br/>LLM]
    V -- fail, evidence supports a fault --> SC[Self-correct<br/>retry with feedback<br/>max R=2]
    SC --> DG
    V -- fail, evidence missing --> B{Budget left<br/>steps < B=8?}
    B -- no --> ESC
    B -- yes --> RT[Router<br/>LLM picks next tool from<br/>controller-built options:<br/>retry, follow pointer, fall back]
    RT --> TL[Tool call<br/>logs / metrics / events / deploys]
    TL --> DG
    RM --> RB{Runbook check}
    RB -- mismatch --> RM
    RB -- ok --> FM[Format report<br/>LLM]
    FM --> SK{Schema check}
    SK -- malformed --> FM
    SK -- ok --> OUT[Report: resolve]
    RB -- retries exhausted --> ESC
    SK -- retries exhausted --> ESC
```

## Bounded autonomy

The LLM proposes (diagnosis, next tool, remediation). A deterministic controller accepts a proposal only if it passes: tool allow-list, step budget `B=8`, evidence verification with `tau=0.6`, runbook and schema checks, and at most `R=2` self-corrections per stage. Anything else ends in escalation to a human.
