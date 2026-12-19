# 1. Project overview
- **Project name:** NimbusLab (mini IaaS console)
- **Name and roll number:** Purvansh Singh,2500321530144
- **Problem chosen:** 1 NimbusLab
- **Summary:** Mini IaaS console that places VMs on hosts, tracks lifecycle and bills tenants.

# 2. System parameters
All values are set in one file: `backend/config.js`.

| Parameter | Value |
|---|---|
| Physical hosts | 4 |
| Each host | 16 physical cores, 32 GB RAM |
| CPU overcommit | 1.5 (24 vCPU per host); RAM is never overcommitted |
| Default placement | Best-Fit (admin can switch to First-Fit) |
| Billing rate | Rs 3 per vCPU-hour, Rs 0.50 per GB-hour of RAM |

# 3. Technical architecture
![Architecture diagram](architecture.png)

| Layer | Service | Runs on | Service model | Why |
|---|---|---|---|---|
| Frontend | Static HTML and JavaScript | Vercel | PaaS (static hosting) | We upload files; Vercel serves them |
| Backend | Node.js + Express REST API | Render | PaaS | We deploy code; Render manages servers and OS |
| Database | PostgreSQL | Neon | PaaS (managed database) | Persistent data without managing a database server |
| Storage | Not needed | - | - | No files are stored |

The backend is stateless. Hosts come from config; VMs, tenants, settings and the event log are stored in Postgres. Placement runs in a database transaction with an advisory lock, so two requests can never over-fill a host. Bills are computed from the event log using only Running periods. Deployment model: public cloud.

# 4. Proof of zero cost
Services used, all on free plans: Vercel Hobby, Render Free, Neon Free, GitHub public repository. No card was entered and no paid plan was started.

# 5. Scaling to 800 users
If all 800 students use the app at once:
- **What fails first:** the Render free instance (one small CPU, sleeps after 15 minutes idle, about a minute to wake) would slow down or time out. Next, Neon Free has limited connections and compute, and creating or moving VMs takes a single global lock, so those requests queue.
- **How elasticity helps:** run more Render instances behind the platform load balancer (possible because the API is stateless), add a connection pooler for the database, cache read-only endpoints such as `GET /api/hosts`, and move to a paid or autoscaling tier. The static frontend already scales on Vercel's CDN.

# 6. Setup and API
Run locally:
```
cd backend
copy .env.example .env     (then fill in the values)
npm install
npm start
```
Then open `frontend/index.html` and set `API_URL` in `frontend/config.js`.

Variables in `.env.example`: `DATABASE_URL, JWT_SECRET, ADMIN_PASSWORD, DEMO_PASSWORD, ROLL_NO, CORS_ORIGIN, PORT`.

Logins: `admin` (password from `ADMIN_PASSWORD`); `class-cse1` and `project-group-a` (password from `DEMO_PASSWORD`).

All routes except `/health` and `/api/login` need the header `Authorization: Bearer <token>`.

| Method | Path | Purpose |
|---|---|---|
| GET | /health | Returns roll_no, problem and commit |
| POST | /api/login | Body `{username, password}`, returns token |
| GET | /api/config | Images, parameters, active policy |
| PUT | /api/policy | Admin only: `{policy: "best-fit" or "first-fit"}` |
| GET | /api/hosts | Capacity, used and free resources per host |
| POST | /api/vms | Body `{name, vcpu, ram, image, tenant_id}`; 409 with exact reason if no host fits |
| GET | /api/vms | Own VMs (admin sees all) |
| PATCH | /api/vms/{id} | Body `{action: "start" / "stop" / "terminate"}` or admin `{action: "migrate", host_id}` |
| GET | /api/tenants | Admin: list tenants |
| POST | /api/tenants | Admin: create tenant |
| GET | /api/tenants/{id}/bill | Bill from the event log |
| GET | /api/events | Event log |

# 7. Important links
- Live demo: https://nimbuslab-frontend-zeta.vercel.app
- Health check: https://nimbuslab-api-vr5q.onrender.com/health
- GitHub: https://github.com/purvanshsingh784-dot/nimbuslab
- Demo video: https://drive.google.com/file/d/1ER7t98QPgynECfjtMw4gnJcDbTOcpPt0/view?usp=drive_link

# 8. Declaration
This is my own individual work, done within the 48 hours, and I can explain every part. AI tools used: Claude (Anthropic), used to generate the initial project code, which I then tested, deployed and reviewed.
