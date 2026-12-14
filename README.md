# GitHub Copilot + Microsoft Foundry Workshop

Hands-on use and creation of Copilot agent harnesses for Thai AP document review with Microsoft Foundry and the Agent Framework. All Contoso invoices, policies and outcomes are synthetic.

## Bangchak agenda

**10:00 AM-3:00 PM**, with lunch from **12:00-1:00 PM**.

| Time | Activity | Owner |
|---|---|---|
| 10:00-10:15 | Introduction and overview | Kandanai |
| 10:15-10:30 | Fabric planning | Pongsatit (Ohm) Isarankura Na Ayuthaya |
| 10:30-11:00 | GitHub/Copilot sign-in, Foundry login and [Lab 1](workshop_guideline/01_setup_lab.md) | |
| 11:00-11:25 | [Lab 2](workshop_guideline/02_capabilities_lab.md) | Kandanai; TAs: Chin, Ice |
| 11:25-11:45 | [Lab 3](workshop_guideline/03_agentdev.md), part 1 | Kandanai; TAs: Chin, Ice |
| 11:45-12:00 | Break within the lab block | |
| 12:00-1:00 | Lunch | |
| 1:00-1:25 | [Lab 3](workshop_guideline/03_agentdev.md), part 2 | Kandanai; TAs: Chin, Ice |
| 1:25-1:45 | [Lab 4](workshop_guideline/04_foundry_portal.md) | Kandanai; TAs: Chin, Ice |
| 1:45-2:15 | [Lab 5](workshop_guideline/05_agent_framework.md) | Kandanai; TAs: Chin, Ice |
| 2:15-2:30 | Break within the lab block | |
| 2:30-3:00 | Beyond the labs: buffer and client Q&A | |

Labs 1-5 take 3 hours, including the two 15-minute breaks. Set up GitHub/Copilot access and the Foundry project before the workshop.

## What the workshop involves

- Use repository instructions, invoke the `/teach` skill and custom agents, and inspect their tool activity.
- Build a Thai invoice-review app and practice using Copilot skills and agents.
- Create a Foundry policy agent and visualize Agent Framework graph routing, human review and multi-agent handoffs.

Only the workshop rules determine invoice outcomes. The exercises do not approve invoices or make payments.

## Local AP review app

The local Thai review app uses the synthetic workshop fixtures. From the repository root, start the
backend in one terminal:

```bash
python -m uvicorn src.backend.main:app --port 8000
```

In another terminal, install the frontend dependencies and start Vite:

```bash
cd src/frontend
npm install
npm run dev
```

Open the local address printed by Vite. Sample browsing and fixture-backed checks work without
Foundry. Live PDF/image OCR and AI chat require valid credentials in the backend-only `.env`;
service failures are shown in Thai rather than replaced with simulated results. The app does not
write to the AP database, approve invoices, or initiate payments.
