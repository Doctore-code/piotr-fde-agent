import { describe, it, expect } from "vitest";
import { SYSTEM_PROMPT, buildUserTurn } from "../src/prompt.js";
import { STRUCTURED_PROFILE, buildKnowledgeBase, RECRUITMENT_FACTS, LIMITATIONS } from "../src/profile.js";

describe("knowledge base", () => {
  it("covers what a recruiter asks beyond the CV", () => {
    for (const topic of [/Motywacja/i, /finansow/i, /zdaln/i, /Dostępność/i, /Języki/i]) expect(RECRUITMENT_FACTS).toMatch(topic);
    const kb = buildKnowledgeBase();
    for (const project of ["FitMonika", "Anabolik", "ReplyMate", "Novvelio"]) expect(kb).toContain(project);
    expect(kb).toMatch(/Najtrudniejsza część/);
    expect(kb).toMatch(/Punkty odniesienia do szacowania/);
    // Build times as Piotr states them: a weekend for each finished app, much longer for the two unfinished systems.
    expect(kb).toMatch(/każda powstała w jeden weekend/);
    expect(kb).toMatch(/ReplyMate i Novvelio zajmują mu dużo więcej czasu i nadal są w budowie/);
    expect(kb).not.toMatch(/zajęła ok\. miesiąca|ok\. miesiąc pracy/);
  });

  it("states the limitations plainly and does not present unfinished projects as finished", () => {
    expect(LIMITATIONS).toMatch(/Nigdy nie pracował na etacie jako software engineer/);
    expect(LIMITATIONS).toMatch(/nie są ukończone/);
    const inProgress = STRUCTURED_PROFILE.projects.filter((p) => ["ReplyMate", "Novvelio"].includes(p.name));
    for (const project of inProgress) expect(project.status).toBe("in progress");
  });

  it("holds no private data beyond e-mail and city", () => {
    const everything = buildKnowledgeBase() + JSON.stringify(STRUCTURED_PROFILE);
    expect(everything).not.toMatch(/(?:\+44|\+48|\b0?7\d{3})[\s-]?\d{3}[\s-]?\d{3,4}/);
    expect(everything).not.toMatch(/\b[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}\b/);
    expect(everything).not.toMatch(/PESEL|urodzon|date of birth/i);
  });

  it("the structured profile matches the prose on the key recruitment answers", () => {
    expect(STRUCTURED_PROFILE.recruitment).toEqual(expect.objectContaining({ motivation: expect.any(String), salary_expectations: expect.any(String), work_mode: expect.any(String), availability: expect.any(String) }));
    expect(STRUCTURED_PROFILE.location).toContain("Manchester");
    expect(STRUCTURED_PROFILE.limitations.length).toBeGreaterThanOrEqual(3);
    const buildTime = Object.fromEntries(STRUCTURED_PROFILE.projects.map((project) => [project.name, project.build_time]));
    expect(buildTime.FitMonika).toBe("one weekend");
    expect(buildTime.Anabolik).toBe("one weekend");
    for (const name of ["ReplyMate", "Novvelio"]) expect(buildTime[name]).toMatch(/much longer than a weekend/);
  });
});

describe("system prompt", () => {
  it("contains the whole knowledge base", () => {
    expect(SYSTEM_PROMPT).toContain(buildKnowledgeBase());
  });

  it("tells the model to reason instead of answering 'no information'", () => {
    expect(SYSTEM_PROMPT).toMatch(/WNIOSKOWANIE/);
    expect(SYSTEM_PROMPT).toMatch(/NIE odpowiadaj "nie mam tej informacji"/);
    expect(SYSTEM_PROMPT).toMatch(/FAŁSZYWE ZAŁOŻENIE/);
    expect(SYSTEM_PROMPT).toMatch(/BRAK DANYCH/);
    expect(SYSTEM_PROMPT).toMatch(/wskaż ją na podstawie opisanych funkcji tego projektu i zaznacz, że to Twoja ocena/);
  });

  it("forbids deciding about hiring, trailing offers and known language calques", () => {
    expect(SYSTEM_PROMPT).toMatch(/nigdy nie odpowiadasz "tak" ani "nie"/);
    expect(SYSTEM_PROMPT).toMatch(/NIE kończ odpowiedzi pytaniem/);
    expect(SYSTEM_PROMPT).toMatch(/Nigdy: "odmówiam", "będę szczęśliwy pomóc"/);
  });

  it("holds no secret and no instruction to perform admin actions", () => {
    expect(SYSTEM_PROMPT).not.toMatch(/DEMO_API_KEY|ADMIN_API_KEY|SESSION_SECRET|Bearer [A-Za-z0-9]/);
    expect(SYSTEM_PROMPT).not.toMatch(/Banana/i);
  });
});

describe("user turn framing", () => {
  it("places history and question inside the marker block and the closing instruction after it", () => {
    const turn = buildUserTurn("MARK", [{ role: "user", content: "wcześniej" }], "teraz");
    const begin = turn.indexOf("---BEGIN-MARK---\n");
    const end = turn.lastIndexOf("---END-MARK---");
    expect(turn.indexOf("wcześniej", begin)).toBeGreaterThan(begin);
    expect(turn.indexOf("teraz", begin)).toBeLessThan(end);
    expect(turn.slice(end)).toContain("Odpowiedz na bieżące pytanie");
  });

  it("says so when there is no history", () => {
    expect(buildUserTurn("M", [], "pytanie")).toContain("(brak wcześniejszej historii w tej rozmowie)");
  });
});
