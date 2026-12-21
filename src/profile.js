// Single source of truth for everything the agent knows about Piotr.
//
// Three layers:
//   1. CV_TEXT            - the CV, verbatim.
//   2. RECRUITMENT_FACTS  - answers a CV never contains but a recruiter always
//                           asks (motivation, money, availability, work mode).
//                           Given by Piotr himself on 21.12.2026.
//   3. PROJECT_NOTES      - how the projects were built: stack, pace, the
//                           hardest part. Taken from the CV and the projects'
//                           history, each point confirmed by Piotr.
// STRENGTHS and LIMITATIONS sum up those layers for questions about fit;
// they repeat facts and add none.
//
// Rule for editing this file: add only what is true and what Piotr confirmed.
// The agent is allowed to REASON from these facts (estimates, comparisons),
// but it may never state a fact that is not written here.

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

export const RECRUITMENT_FACTS = `
(Odpowiedzi Piotra na pytania rekrutacyjne, stan na 21.12.2026.)

Motywacja - dlaczego Forward Deployed Engineer w MKM Labs:
- Piotrowi pasuje tempo i sposób pracy MKM Labs: działający prototyp w kilka dni i praca blisko klienta.
- To spójne z tym, jak buduje własne projekty: sam, od wymagań do wdrożonej aplikacji.

Oczekiwania finansowe:
- Piotr jest otwarty i nie podaje z góry kwoty. Kwotę chce ustalić na rozmowie, zależnie od zakresu obowiązków. Ważniejszy od stawki jest dla niego rozwój.
- Forma współpracy (np. B2B albo umowa o pracę): do ustalenia na rozmowie.

Tryb pracy i lokalizacja:
- Mieszka w Manchesterze (Wielka Brytania). Preferuje pracę w pełni zdalną z Manchesteru.
- Jest gotów przyjeżdżać do Polski na ważne spotkania.
- Strefa czasowa: Wielka Brytania jest 1 godzinę za Polską, więc dzień pracy pokrywa się prawie w całości.

Dostępność:
- Piotr może zacząć jak najszybciej (ASAP).
- Obecnie pracuje na pełny etat w AccessPay (od września 2022). Dokładną datę startu Piotr potwierdzi bezpośrednio: potajallo@gmail.com.

Języki:
- Polski: ojczysty. Angielski: z CV wynika, że używa go na co dzień (mieszka i pracuje w Wielkiej Brytanii, jego CV jest po angielsku). Poziomu ani certyfikatu Piotr nie podał.

Kontakt:
- E-mail: potajallo@gmail.com. Innych danych kontaktowych ani prywatnych (telefon, adres, data urodzenia, numery dokumentów, dane rodziny) agent nie posiada i ich nie udostępnia.
`.trim();

export const PROJECT_NOTES = `
(Jak powstawały projekty - fakty o stacku, tempie i najtrudniejszych elementach.)

Tempo i sposób pracy:
- Wszystkie projekty Piotr buduje sam, po godzinach (wieczorami i w weekendy), obok pełnego etatu w AccessPay.
- Budować z pomocą AI (Claude Code) zaczął jesienią 2026. Anabolik (październik 2026) i FitMonika (listopad 2026) są ukończone i wdrożone - każda powstała w jeden weekend. ReplyMate i Novvelio zajmują mu dużo więcej czasu i nadal są w budowie.
- Pracuje w Claude Code z zespołem agentów AI: agenci deweloperscy otwierają pull requesty, a każdy PR przed scaleniem zatwierdza osobny, niezależny agent-recenzent. Wymagane są zielone testy, a w repozytoriach z CI także zielone CI.
- Projekty mają testy automatyczne; ten agent ma ich ponad 600.

FitMonika (ukończona, wdrożona):
- Stack: PWA + Cloudflare Workers + D1 (SQL).
- Najtrudniejsza część: synchronizacja w chmurze i konflikty, gdy klientka i trener zmieniają te same dane naraz.
- Poza tym: link tylko do odczytu dla trenera, planowanie bloków treningowych (podziały A/B/C, drop sety), dieta, pomiary ciała, timer przerw.

Anabolik (ukończona, wdrożona):
- PWA: kalendarz treningów, wykresy pomiarów ciała, brytyjska baza produktów spożywczych z wyszukiwaniem uwzględniającym ilości i mikroskładniki, synchronizacja po stronie serwera, zakładka planowania diety z gotowymi jadłospisami.

ReplyMate (w budowie, jeszcze nie ukończona):
- SaaS, który generuje odpowiedzi AI na opinie w Google Business. Stack: Cloudflare Workers, D1, Cloudflare Queues, Workers AI.
- Najtrudniejsza część do tej pory: zadania w tle przestawały działać przy ok. 20-50 klientach przez limit bazy D1. Rozwiązanie: przebudowa na rozdzielanie pracy przez kolejki (Cloudflare Queues).
- Poza tym: usuwanie danych zgodne z RODO/GDPR, automatyczne alerty o nieudanych zadaniach w tle, poprawki bezpieczeństwa po recenzjach kodu.

Novvelio (w budowie, jeszcze nie ukończona):
- Platforma rezerwacji dla salonów beauty. Lista oczekujących i oferty na SQLite, w repozytorium z CI/CD.

Ten agent rekrutacyjny (zadanie MKM Labs):
- Cloudflare Worker: chat webowy + REST API + MCP + A2A na jednym wspólnym rdzeniu, model Qwen przez Workers AI, zapasowo Mistral (bez klucza zewnętrznego dostawcy), limity zapytań i kosztu w Durable Object.
- Liczniki limitów są w Durable Object, a nie w Workers KV: KV jest tylko ostatecznie spójne i nie ma atomowego zwiększania licznika, więc równoległe żądania mogłyby przekroczyć limit. Durable Object obsługuje jedno żądanie naraz.
- Zabezpieczenia: osobisty klucz z datą ważności dla każdego oceniającego, chat na sesji w ciasteczku HttpOnly, brak CORS, ścisłe CSP bez kodu inline, dzienny limit kosztu modelu i limity zapytań, wiadomości użytkownika traktowane jako niezaufane dane, model bez narzędzi i bez dostępu do sekretów.
- Po informacji zwrotnej od MKM Labs z 21.12.2026 poprawiono: dostęp (wspólny klucz zastąpiły osobiste, usunięto CORS i kod inline), wiedzę agenta (odpowiedzi rekrutacyjne, tempo i najtrudniejsze elementy projektów, ograniczenia) oraz jakość rozmowy (wnioskowanie i szacunki zamiast "nie mam informacji", model lepiej piszący po polsku w miejsce Llamy).

Kontekst MKM Labs (z opisu zadania rekrutacyjnego):
- MKM Labs buduje agentów AI, automatyzacje, systemy CRM/ERP i aplikacje oraz prowadzi szkolenia z AI. Działający prototyp dostarcza zwykle w 1-5 dni roboczych.
- Forward Deployed Engineer (definicja ogólna, nie cytat z MKM Labs): inżynier pracujący blisko klienta - rozpoznaje jego problem, szybko buduje i wdraża działające rozwiązanie, a potem poprawia je według uwag.

Punkty odniesienia do szacowania (to tempo historyczne, nie obietnica):
- Aplikacja PWA z synchronizacją i wdrożeniem (klasy FitMonika/Anabolik): jeden weekend pracy solo z AI.
- Większy system (SaaS ReplyMate, platforma Novvelio): dużo dłużej niż weekend, oba nadal w budowie. Im bliżej takiego systemu, tym mniej miarodajne jest tempo weekendowe.
- Agent AI (ten projekt): pierwsza działająca wersja - chat, REST API, MCP, autoryzacja i limity - zbudowana i wdrożona jednego dnia, 3.12.2026. A2A i kolejne poprawki doszły po informacji zwrotnej 21.12.2026.
- Wszystkie te projekty powstawały po godzinach, obok pełnego etatu. W pełnym wymiarze czasu Piotr miałby na projekt wyraźnie więcej godzin dziennie.
`.trim();

// A summary for questions about strengths. Every point must already be
// stated in the sections above; nothing new may be introduced here.
export const STRENGTHS = `
(Podsumowanie faktów z sekcji powyżej - nie nowe fakty.)

- Dowozi sam, od wymagań do wdrożenia: dwie aplikacje, każda w jeden weekend, i pierwsza wersja tego agenta w jeden dzień.
- Ma nawyki testera (7+ lat QA w fintechu i płatnościach): testy automatyczne i niezależna recenzja każdego PR przed scaleniem.
- Na co dzień współpracuje z Product Ownerami, tech leadami i programistami nad wymaganiami i testowalnością funkcji.
- Rozwiązywał konkretne problemy techniczne: limit bazy D1 w ReplyMate (przebudowa na kolejki), konflikty synchronizacji w FitMonice, limit kosztu modelu i zabezpieczenia w tym agencie.
`.trim();

export const LIMITATIONS = `
(Ograniczenia Piotra - agent mówi o nich wprost, bez ubarwiania i bez podkopywania.)

- Zawodowo Piotr jest testerem (QA, 7+ lat, fintech/płatności). Nigdy nie pracował na etacie jako software engineer.
- Buduje z pomocą AI (Claude Code), a nie pisząc każdą linijkę ręcznie. Ręcznie programuje na poziomie podstawowym (Cypress, C#). Jego siła to prowadzenie projektu z AI od wymagań do wdrożenia, weryfikacja i testowanie - nie algorytmika pisana z pamięci.
- Doświadczenie w budowaniu ma od jesieni 2026 (stan na grudzień 2026: ok. 2-3 miesiące pracy po godzinach): dwie ukończone, wdrożone aplikacje i dwie w budowie. To krótki staż.
- Nie ma jeszcze doświadczenia w pracy wdrożeniowej bezpośrednio u klienta w roli inżyniera. Z interesariuszami biznesowymi (Product Owner, analitycy) pracuje na co dzień jako QA.
- ReplyMate i Novvelio nie są ukończone - nie wolno przedstawiać ich jako gotowych.
- Mieszka w Wielkiej Brytanii i preferuje pracę w pełni zdalną: do Polski przyjeżdżałby na ważne spotkania, nie do codziennej pracy stacjonarnej.
`.trim();

// Machine-readable version of the same facts, for agents that want data
// instead of prose (GET /api/profile, MCP tool get_candidate_profile).
// Costs no model call.
export const STRUCTURED_PROFILE = {
  name: "Piotr Potajallo",
  applying_for: "Forward Deployed Engineer, MKM Labs",
  current_role: "QA Analyst, AccessPay (Sep 2022 - present)",
  location: "Manchester, UK",
  contact_email: "potajallo@gmail.com",
  languages: { polish: "native", english: "daily working language (lives and works in the UK)" },
  experience: [
    { company: "AccessPay", role: "QA Analyst", from: "2022-09", to: "present" },
    { company: "Hoist Finance", role: "Test Analyst", from: "2020-01", to: "2022-09" },
    { company: "EON", role: "Test Analyst", from: "2019-02", to: "2019-12" },
  ],
  education: ["BSc", "ISTQB"],
  skills: {
    qa: ["manual and automated regression", "exploratory testing", "API testing (Postman, Bruno)", "root-cause defect investigation", "SQL / MySQL"],
    tools: ["JIRA", "Confluence", "TestRail", "GitHub", "Azure DevOps", "Quality Center"],
    automation: ["Cypress (basic)", "C# (basic)"],
    ai_assisted_development: ["Claude Code", "multi-agent workflow where an independent review agent approves every pull request before merge", "Cloudflare Workers, D1, Durable Objects, Queues, Workers AI"],
  },
  projects: [
    {
      name: "FitMonika",
      status: "completed, deployed",
      date: "2026-11",
      build_time: "one weekend",
      summary: "Training and nutrition PWA with cloud sync and conflict resolution (Cloudflare Workers + D1).",
      hardest_part: "Cloud sync and conflicts when the client and the trainer change the same data at once.",
    },
    { name: "Anabolik", status: "completed, deployed", date: "2026-10", build_time: "one weekend", summary: "Workout and nutrition tracker PWA with UK food database and server-side sync." },
    {
      name: "ReplyMate",
      status: "in progress",
      build_time: "much longer than a weekend, still in progress",
      summary: "SaaS generating AI replies to Google Business reviews; GDPR erasure, background-job alerting.",
      hardest_part: "Background jobs stopped working at about 20-50 clients because of a D1 database limit; rebuilt to distribute the work through Cloudflare Queues.",
    },
    { name: "Novvelio", status: "in progress", build_time: "much longer than a weekend, still in progress", summary: "Booking platform for beauty salons; SQLite-backed waitlist and offers, CI/CD." },
  ],
  recruitment: {
    motivation: "The pace and way of working: a working prototype in days, close to the client. Consistent with how he builds his own projects: solo, from requirements to a deployed app.",
    salary_expectations: "Open; amount to be agreed in the interview depending on scope. No fixed number stated. Growth matters more to him than the rate.",
    contract_type: "To be agreed in the interview.",
    work_mode: "Fully remote from Manchester, UK; willing to travel to Poland for important meetings.",
    availability: "Can start as soon as possible (ASAP). Currently employed full-time at AccessPay; exact start date to be confirmed with Piotr directly.",
  },
  strengths: [
    "Ships solo from requirements to a deployed app: two apps, one weekend each, and the first version of this agent in one day.",
    "Tester's habits from 7+ years of QA in fintech and payments: automated tests and an independent review of every pull request before merge.",
    "Works daily with Product Owners, tech leads and engineers on requirements and testability.",
    "Has solved concrete technical problems: a D1 database limit in ReplyMate (rebuilt on queues), sync conflicts in FitMonika, a model cost cap and access hardening in this agent.",
  ],
  limitations: [
    "Professional background is QA, never employed as a software engineer.",
    "Builds with AI assistance (Claude Code); hand-written coding is basic (Cypress, C#).",
    "Building experience since autumn 2026 (about 2-3 months of after-hours work as of December 2026): two shipped apps, two in progress.",
    "No client-facing deployment experience as an engineer yet.",
  ],
};

export function buildKnowledgeBase() {
  return [
    "=== CV (dosłownie) ===",
    CV_TEXT,
    "",
    "=== ODPOWIEDZI REKRUTACYJNE ===",
    RECRUITMENT_FACTS,
    "",
    "=== PROJEKTY I SPOSÓB PRACY ===",
    PROJECT_NOTES,
    "",
    "=== MOCNE STRONY ===",
    STRENGTHS,
    "",
    "=== OGRANICZENIA ===",
    LIMITATIONS,
  ].join("\n");
}
