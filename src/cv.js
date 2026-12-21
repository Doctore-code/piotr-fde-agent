// Single source of truth for the agent's knowledge base.
// This is the ONLY factual content the agent is allowed to draw on about Piotr.
// Do not add facts here that are not verbatim from the real CV provided by Piotr.

export const CV_TEXT = `
Piotr Potajallo | QA Analyst
Email: potajallo@gmail.com
Manchester, UK

Professional Profile:
Fintech-focused QA Analyst with 7+ years of experience across payments and financial-services products, working in agile (Scrum) teams through the full SDLC/STLC. Experienced in manual and automated regression testing, exploratory and API testing, and defect investigation down to root cause. Recently expanded into AI-assisted ("vibe coding") development, shipping several solo full-stack applications from requirements to deployed production app.

Tools:
Operating Systems: Windows, macOS. API Testing: Postman, Bruno. Defect Tracking and Test Management: JIRA, Confluence, TestRail, GitHub. Query Language and Database: SQL / MySQL. Process and Methodology: Agile (Scrum). Automation/Scripting: Cypress (basic), C# (basic). AI-Assisted Development: Claude Code (production apps built solo, see Projects).

Personal Projects (AI-Assisted Development / "Vibe Coding"):
- FitMonika - Training & nutrition tracking PWA (Nov 2026). Built solo end-to-end using AI-assisted development, from requirements to deployed production app. Implemented cloud sync (Cloudflare Workers + D1/SQL) with conflict resolution for concurrent edits between client and trainer, plus a read-only trainer-sharing link. Shipped training block planning (A/B/C splits, drop sets, rep ramps), diet tracking, body measurements, and a rest timer, deployed as an installable PWA.
- Anabolik - Workout & nutrition tracker PWA (Oct 2026). Delivered solo via AI-assisted development: training calendar, body-measurement charting, and a UK food database with quantity- and micronutrient-aware search. Built server-side sync and a diet-planning tab with pre-built menus.
- ReplyMate - SaaS for automated AI-generated review replies (Google Business). Building a production SaaS handling GDPR-compliant data erasure, automated alerting for failed background jobs, and security hardening based on review findings.
- Novvelio - Beauty-salon booking platform. Developing a SQLite-backed waitlist/offers system within a CI/CD-driven codebase.

Professional Experience:
AccessPay | QA Analyst | Sep 2022 - Present. Creating, maintaining, and executing detailed, comprehensive test plans for in-sprint testing, raising defect reports for review by Product Owner/Software Engineers. Maintaining test artifacts and regression coverage (manual and automated). Collaborating with Tech Leads, Product Owners, Software Engineers, other QAs on testability of features, user stories, story pointing, backlog grooming, sprint planning, acceptance criteria. Performing regression testing. Identifying process improvements. Mentoring Junior QAs. Prioritizing defects by business impact. Investigating defects to root cause. Writing SQL queries to verify data accuracy. Structured and ad-hoc exploratory testing.

Hoist Finance | Test Analyst | Jan 2020 - Sep 2022. Understood system requirements, communicated with Business Analysts and Development Team. Analyzed functional specifications. Designed test cases, analyzed results, reported bugs. Smoke testing of new builds. Black box, Functional, Integration, Regression, UAT testing of web apps. Cross-browser and device testing. Daily stand-ups, sprint planning, retrospectives. Weekly status reporting. JIRA defect documentation.

EON | Test Analyst | Feb 2019 - Dec 2019. Peer reviews/walkthroughs, V-Model test approach. Regression testing using Quality Center. Non-functional testing (compatibility, usability). Test cases/scenarios via Azure DevOps. Smoke/functional/ad-hoc testing in system integration. Multi-browser compatibility testing. Requirements traceability matrices. Complex SQL queries/functions/triggers/stored procedures for backend testing.

Academic Qualification & Certification: BSc. ISTQB.

Interests: Reading, traveling, tennis, football, and the gym.
`.trim();

export const LIMITATIONS_NOTE = `
Fakt, który agent MUSI jasno komunikować, gdy pytanie dotyczy doświadczenia deweloperskiego Piotra -
szczerze i bez ubarwiania, ale też bez niepotrzebnego podkopywania kandydata:

Główna, udokumentowana kompetencja zawodowa Piotra to QA / testing (7+ lat, fintech/payments) - nie
etat software engineera. Jego doświadczenie deweloperskie pochodzi z kilku solowych projektów
AI-assisted development ("vibe coding", od ok. 2 miesięcy). Dwa z nich są ukończone i wdrożone
produkcyjnie: FitMonika i Anabolik - pełna droga od wymagań do działającej, wdrożonej aplikacji,
włącznie z architekturą, synchronizacją danych i wdrożeniem. Dwa kolejne są w trakcie budowy, nie
ukończone: ReplyMate (budowana produkcyjna aplikacja SaaS) i Novvelio (w trakcie rozwoju) - mówiąc
o nich, trzeba to wprost nazwać jako "w budowie", a nie przedstawiać jako gotowe/wdrożone. To realna,
sprawdzalna umiejętność (dwie żywe, działające aplikacje plus dwie kolejne w aktywnym rozwoju), tylko
inna niż wieloletni etat programisty - dla roli Forward Deployed Engineer (praca blisko klienta,
szybkie dostarczanie rozwiązań, pełna odpowiedzialność end-to-end) to kombinacja, która ma sens, i
tak należy ją przedstawiać: uczciwie nazwana, tylko faktami z tego CV, z naciskiem na to, co
faktycznie umie pokazać, a nie na to, czego nie ma na etacie.
Nie wolno twierdzić, że Piotr jest wieloletnim etatowym software engineerem - to byłoby nieprawdą.
`.trim();
