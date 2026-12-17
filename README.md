# ISKCON Nandotsav - Event Judging Application

## Overview
The ISKCON Nandotsav Judging Application is a comprehensive, role-based web platform built to streamline the evaluation process for large-scale school events and competitions. It digitizes the traditional paper-based scoring system, offering real-time leaderboards, dynamic room assignments, and seamless communication between administrators and judges.

## How It Helps the Organization
- **Efficiency & Speed**: Eliminates manual data entry and score calculation. Judges input scores directly, and the system instantly updates leaderboards.
- **Transparency & Accuracy**: Ensures standard evaluation parameters across all events. Reduces human error in tallying scores.
- **Centralized Management**: Administrators can manage rooms, assign judges dynamically, and broadcast announcements from a single dashboard.
- **Real-time Coordination**: Built-in messaging and help request features allow judges to instantly communicate with admins if they face issues in their assigned rooms.

## Tech Stack
- **Backend**: Node.js 20+, Express 5
- **Frontend**: EJS pages with plain CSS and JavaScript modules (no build step)
- **Database**: MySQL 8 or a compatible service such as TiDB Cloud

## Run it on your computer
1. Install the packages: `npm install`
2. Copy `.env.example` to `.env`, then fill in your MySQL login, `SESSION_SECRET` and `ADMIN_PASSWORD`.
3. Start it: `npm run dev`, then open http://localhost:8080

The database, tables and first admin account are created automatically. A database made with an older version of this app is upgraded in place, and its data is kept.

| Command | What it does |
| --- | --- |
| `npm start` | Runs the app |
| `npm run dev` | Runs it and restarts on changes |
| `npm run db:setup` | Creates or upgrades the database, then exits |
| `npm test` | Runs the tests in temporary databases (`nandotsav_test`, `nandotsav_upgrade_test`) |

## Run an event
The **Overview** page has a checklist that follows these steps:
1. **Students**: import a CSV with the columns `SCHOOL, GROUP_ID, EVENT, CLASS, SEC, NAME`. A template is in the import window.
2. **Events & criteria**: add what judges score, and the maximum points.
3. **Rooms**: create a room for each event.
4. **Students**: filter by event, select everyone and move them to a room.
5. **Judges**: assign judges. Each new judge gets a password that is shown once (and emailed, if email is set up).
6. **Students**: mark who is present. Each student gets a permanent number such as `DR01`.
7. Judges score and press "I'm done". The admin then closes the room, which locks its scores.

**Total or average?** The leaderboard ranks by total points by default. If students in one event were scored by different numbers of judges, switch to "Average per judge".

## Put it online for free
You need two things: a MySQL database and a host for the app.

### 1. Database: TiDB Cloud Starter
1. Create a free Starter instance at https://tidbcloud.com.
2. Open **Connect** and generate a password.
3. Build the address below. Special characters in the password must be URL-encoded (`@` becomes `%40`).

   `mysql://USER:PASSWORD@HOST:4000/nandotsav`

### 2a. App on Render
1. Push this repository to GitHub.
2. In Render choose **New > Blueprint** and select the repository. It reads `render.yaml`.
3. Enter `DATABASE_URL`, `ADMIN_NAME`, `ADMIN_EMAIL` and `ADMIN_PASSWORD` when asked.

A free Render app sleeps after 15 minutes without visitors and then needs about a minute to wake up. Open it shortly before the event starts.

### 2b. Or the app on Vercel
1. Import the repository in Vercel. `vercel.json` holds the settings.
2. Add the environment variables `DATABASE_URL`, `SESSION_SECRET` (a long random text), `ADMIN_NAME`, `ADMIN_EMAIL` and `ADMIN_PASSWORD`, then deploy.
3. Choose a function region close to your database, or every click will feel slow.

### Email
Email is optional. Render's free plan blocks the usual mail ports, so Gmail does not work there. Use a [Brevo](https://www.brevo.com) API key (`BREVO_API_KEY` and `EMAIL_FROM`) instead, or hand the passwords to the judges yourself.

### Public demo
`DEMO_MODE=true` adds demo logins with a publicly known password, and sample data when the database is empty. Use it only with a separate database, never for a real event.

## Project structure
| Path | Contents |
| --- | --- |
| `server.js` | The app: security, sessions, routes, errors |
| `api/index.js` | Entry point for Vercel |
| `config/` | Database connection, tables, session storage |
| `middleware/` | Access checks |
| `routes/` | One file per topic |
| `services/` | Shared rules and email |
| `views/`, `public/` | Pages, styles and browser scripts |
| `test/` | Automated tests |

## License
ISC License
