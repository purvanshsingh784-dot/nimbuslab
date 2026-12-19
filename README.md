# 1. Project overview
- **Project:** NimbusLab, a mini IaaS console
- **Name / Roll no.:** YOUR NAME / YOUR ROLL NUMBER
- **Problem chosen:** 1 NimbusLab
- **Summary (15 words max):** Mini IaaS console: places VMs on simulated hosts, tracks lifecycle, bills tenants.

# 2. System parameters
Set in one file: `backend/config.js`.
| Parameter | Value |
|---|---|
| Physical hosts | 4 |
| Each host | 16 cores, 32 GB RAM |
| CPU overcommit | 1.5 (24 vCPU per host), RAM never overcommitted |
| Default placement | Best-Fit (admin can switch to First-Fit) |
| Billing | Rs 3 per vCPU-hour, Rs 0.50 per GB-hour |

# 3. Technical architecture
(Insert architecture diagram here: `docs/architecture.png`)
| Layer | Service | Runs on | Model | Why |
|---|---|---|---|---|
| Frontend | Static HTML/JS | Vercel | SaaS-style static hosting (PaaS) | no servers to manage |
| Backend | Node.js + Express | Render | PaaS | we deploy code, the platform runs it |
| Database | Postgres | Neon | DBaaS (PaaS) | persistent, managed |
| Storage | not needed | - | - | - |

The backend is stateless: hosts are a config, VM state and the event log live in Postgres. Placement runs in a DB transaction with an advisory lock so two requests can never over-fill a host.

# 4. Proof of zero cost
Vercel Hobby, Render Free, Neon Free. No card was entered and no paid plan was started.

# 5. Scaling to 800 users
FILL IN: what fails first (Render free instance sleeps/has one small CPU; Neon free connection limit and the single placement lock),
and how elasticity would fix it (more Render instances, connection pooling, caching GET /api/hosts, serverless functions).

# 6. Setup and API
```
cd backend && cp .env.example .env   # fill values
npm install && npm start             # API on :3000
# open frontend/index.html (set API_URL in frontend/config.js)
```
Env vars: `DATABASE_URL, JWT_SECRET, ADMIN_PASSWORD, DEMO_PASSWORD, ROLL_NO, CORS_ORIGIN, PORT`.
Seed logins: `admin` / ADMIN_PASSWORD, `class-cse1` and `project-group-a` / DEMO_PASSWORD.

All routes except `/health` and `/api/login` need `Authorization: Bearer <token>`.
| Method | Path | Purpose |
|---|---|---|
| GET | /health | `{roll_no, problem, commit}` |
| POST | /api/login | `{username,password}` returns token |
| GET | /api/config | images, parameters, policy |
| PUT | /api/policy | admin: `{policy:"best-fit"\|"first-fit"}` |
| GET | /api/hosts | capacity, used, free per host |
| POST | /api/vms | `{name,vcpu,ram,image,tenant_id(admin)}`; 409 with reason if no host fits |
| GET | /api/vms | own VMs (admin: all) |
| PATCH | /api/vms/{id} | `{action:"start"\|"stop"\|"terminate"}` or admin `{action:"migrate",host_id}` |
| GET/POST | /api/tenants | admin: list / create tenant |
| GET | /api/tenants/{id}/bill | bill from event log (Running periods only) |
| GET | /api/events | event log |

# 7. Important links
Live demo: ... | /health: ... | GitHub: ... | Demo video: ...

# 8. Declaration
This is my own work, done in the 48 hours. AI tools used: FILL IN (e.g. Claude, for generating the initial code skeleton; I reviewed and understand every file).
