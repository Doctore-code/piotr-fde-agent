import { describe, it, expect } from "vitest";
import { dropUnfinishedTail, stripTrailingOffer, fixKnownCalques, polishReply } from "../src/reply_polish.js";

describe("a reply cut off by the token limit", () => {
  it("loses the unfinished sentence and keeps everything before it", () => {
    expect(dropUnfinishedTail("Piotr zbudował dwie aplikacje. Trzecia jest w bud")).toBe("Piotr zbudował dwie aplikacje.");
    expect(dropUnfinishedTail("He shipped two apps. The third one is still in prog")).toBe("He shipped two apps.");
  });

  it("is left alone when it already ends with a full sentence", () => {
    for (const text of ["Piotr mieszka w Manchesterze.", "Czy to wystarczy?", "Gotowe!", 'Nazwał to "weekendem".', "**Tak to wygląda.**"]) {
      expect(dropUnfinishedTail(text)).toBe(text);
    }
  });

  it("does not cut after an abbreviation or inside a number", () => {
    expect(dropUnfinishedTail("Zadania stawały przy ok. 20-50 klientach. Rozwiązaniem były kolejki, np. Cloudflare Que")).toBe(
      "Zadania stawały przy ok. 20-50 klientach.",
    );
    expect(dropUnfinishedTail("Koszt to 2.5 neurona. Budżet wynosi 9.5 tys")).toBe("Koszt to 2.5 neurona.");
  });

  it("drops an unfinished list item and a heading left without items", () => {
    expect(dropUnfinishedTail("Za:\n- Siedem lat w QA\n- Dwie wdrożone aplikacje\n- Szybko się ucz")).toBe("Za:\n- Siedem lat w QA\n- Dwie wdrożone aplikacje");
    expect(dropUnfinishedTail("Piotr ma mocne strony.\n\nRyzyka:\n- Nigdy nie prac")).toBe("Piotr ma mocne strony.");
  });

  it("keeps the text when nothing complete would remain", () => {
    expect(dropUnfinishedTail("Piotr zbudował dwie aplikacje i jedną w bud")).toBe("Piotr zbudował dwie aplikacje i jedną w bud");
    expect(dropUnfinishedTail("")).toBe("");
  });
});

describe("a closing offer of further help", () => {
  it("is removed in Polish", () => {
    for (const offer of [
      "Czy chciałbyś dowiedzieć się więcej o jego projektach?",
      "Czy chcesz, żebym opisał ReplyMate?",
      "Czy mogę w czymś jeszcze pomóc?",
      "Daj znać, jeśli chcesz poznać szczegóły.",
      "Jeśli masz dodatkowe pytania, chętnie odpowiem.",
      "W razie pytań służę pomocą.",
      "Chętnie odpowiem na kolejne pytania.",
      "Będę szczęśliwy pomóc w dalszych pytaniach.",
      "Mogę też opowiedzieć więcej o FitMonice.",
    ]) {
      expect(stripTrailingOffer(`Piotr pracuje w AccessPay od września 2022. ${offer}`), offer).toBe("Piotr pracuje w AccessPay od września 2022.");
    }
  });

  it("is removed in English", () => {
    for (const offer of [
      "Would you like to know more about his projects?",
      "Let me know if you need more detail.",
      "Feel free to ask about anything else.",
      "If you have any other questions, I'm happy to help.",
      "Is there anything else you would like to know?",
      "I'd be happy to go into more detail.",
    ]) {
      expect(stripTrailingOffer(`Piotr has worked at AccessPay since September 2022. ${offer}`), offer).toBe("Piotr has worked at AccessPay since September 2022.");
    }
  });

  it("is removed when it stands in a paragraph of its own, and when there are two of them", () => {
    expect(stripTrailingOffer("Piotr mieszka w Manchesterze.\n\nCzy chciałbyś wiedzieć coś jeszcze?")).toBe("Piotr mieszka w Manchesterze.");
    expect(stripTrailingOffer("Piotr mieszka w Manchesterze. Daj znać, jeśli chcesz więcej. Chętnie pomogę.")).toBe("Piotr mieszka w Manchesterze.");
  });

  it("leaves ordinary endings alone", () => {
    for (const text of [
      "Dokładną datę startu Piotr potwierdzi sam.",
      "Decyzja należy do Was.",
      "Jeśli projekt jest bliżej ReplyMate niż FitMoniki, tempo weekendowe przestaje być miarodajne.",
      "The decision is yours.",
      "If the project is closer to ReplyMate, the weekend pace no longer applies.",
      "Piotr chętnie przyjeżdżałby do Polski na ważne spotkania.",
      "Na pytanie, czy chce pracować zdalnie, odpowiada: tak.",
    ]) {
      expect(stripTrailingOffer(text), text).toBe(text);
    }
  });

  it('keeps a last sentence that starts with "Mogę też..." and carries a fact', () => {
    const before = "Piotr pracuje w QA od ponad siedmiu lat.";
    for (const fact of [
      "Mogę też dodać, że zbudował FitMonikę w weekend.",
      "Mogę jeszcze powiedzieć, że oba projekty powstały w jeden weekend.",
      "Mogę również potwierdzić, że pracuje zdalnie z UK.",
      "Mogę także wskazać najtrudniejszą część: synchronizację danych.",
      "Mogę też opisać, że ReplyMate jest nadal w budowie.",
    ]) {
      expect(stripTrailingOffer(`${before} ${fact}`), fact).toBe(`${before} ${fact}`);
    }
  });

  it('still removes "Mogę też..." when it only offers more', () => {
    const before = "Piotr pracuje w QA od ponad siedmiu lat.";
    for (const offer of [
      "Mogę też opowiedzieć o ReplyMate.",
      "Mogę również pomóc w innych pytaniach.",
      "Mogę też podać więcej szczegółów.",
      "Mogę jeszcze rozwinąć wątek Novvelio.",
      "Mogę jeszcze coś dodać?",
      "Mogę opowiedzieć więcej o jego projektach.",
    ]) {
      expect(stripTrailingOffer(`${before} ${offer}`), offer).toBe(before);
    }
  });

  it('keeps a closing "Jeśli..." or "If you..." sentence that is a conclusion about Piotr', () => {
    const pl = "Piotr ma ponad siedem lat w QA.";
    for (const conclusion of [
      "Jeśli potrzebujecie kogoś, kto szybko dowozi i chce się więcej nauczyć, będzie dobrym wyborem.",
      "Jeśli chcecie osoby, która zna szczegóły wdrożeń u klienta, to jest jego słabsza strona.",
      "Jeśli potrzebujecie kogoś na miejscu, chętnie przyjeżdżałby do Polski na ważne spotkania.",
      "Jeśli potrzebujecie osoby, która może pomóc klientom od pierwszego dnia, Piotr jeszcze tego nie robił.",
    ]) {
      expect(stripTrailingOffer(`${pl} ${conclusion}`), conclusion).toBe(`${pl} ${conclusion}`);
    }

    const en = "Piotr has over seven years in QA.";
    for (const conclusion of [
      "If you need someone who can help customers from day one, he is not there yet.",
      "If you want someone who learns fast and ships more than he promises, he fits.",
      "If you have a client with hard questions about payments, he knows that domain.",
      "If you need more enterprise experience, that is the main risk.",
      "If you would like a person who is happy to learn on the job, Piotr is a good choice.",
    ]) {
      expect(stripTrailingOffer(`${en} ${conclusion}`), conclusion).toBe(`${en} ${conclusion}`);
    }
  });

  it('still removes a closing "Jeśli..." or "If you..." sentence that offers more', () => {
    const pl = "Piotr ma ponad siedem lat w QA.";
    for (const offer of [
      "Jeśli masz dodatkowe pytania, chętnie odpowiem.",
      "Jeśli chcesz poznać szczegóły, daj znać.",
      "Jeśli chcecie wiedzieć więcej, pytajcie śmiało.",
      "Jeśli chcesz, mogę opisać ReplyMate dokładniej.",
      "Jeśli potrzebujesz więcej szczegółów, podam je.",
      "Jeśli macie pytania, jestem do dyspozycji.",
    ]) {
      expect(stripTrailingOffer(`${pl} ${offer}`), offer).toBe(pl);
    }

    const en = "Piotr has over seven years in QA.";
    for (const offer of [
      "If you have any other questions, I'm happy to help.",
      "If you need more detail, just ask.",
      "If you'd like more details, let me know.",
      "If you want, I can go into more detail.",
      "If you have questions about his projects, feel free to ask.",
      "If you would like to know more, I'd be glad to explain.",
    ]) {
      expect(stripTrailingOffer(`${en} ${offer}`), offer).toBe(en);
    }
  });

  // The prompt tells the agent to say where the missing fact can be had:
  // "Piotr odpowie sam: <e-mail>". That sentence is the answer.
  it("keeps a closing sentence that sends the reader to Piotr", () => {
    const pl = "Dokładnej daty startu nie mam w swoich danych.";
    for (const referral of [
      "Jeśli chcecie poznać datę startu, napiszcie do Piotra: piotr@example.com.",
      "Jeśli potrzebujecie dokładnej daty, zapytajcie Piotra: piotr@example.com.",
      "W razie pytań o wynagrodzenie Piotr odpowie sam: piotr@example.com.",
      "W razie pytań o stawkę Piotr odpowie sam.",
      "Jeśli chcecie znać dokładną datę, napiszcie bezpośrednio do Piotra.",
      "Jeśli potrzebujesz tej informacji, skontaktuj się z Piotrem.",
      "Daj znać Piotrowi, on poda dokładny termin.",
      "Jeśli chcecie poznać stawkę, zapytajcie go bezpośrednio.",
      "Jeśli potrzebujecie dokładnej daty, napiszcie do niego.",
      "Jeśli chcesz to potwierdzić, zapytaj jego samego.",
      "Jeśli chcesz dokładnej daty, napisz na piotr@example.com.",
    ]) {
      expect(stripTrailingOffer(`${pl} ${referral}`), referral).toBe(`${pl} ${referral}`);
    }

    const en = "I do not have his exact start date.";
    for (const referral of [
      "If you want the exact start date, please ask Piotr directly: piotr@example.com.",
      "If you need the exact date, just ask Piotr at piotr@example.com.",
      "If you need the exact date, just ask him directly.",
      "Feel free to contact Piotr about it.",
      "If you have questions about salary, Piotr will answer them himself.",
      "Feel free to email him at piotr@example.com.",
      "Please let me know if that is not enough; Piotr can confirm the date himself.",
    ]) {
      expect(stripTrailingOffer(`${en} ${referral}`), referral).toBe(`${en} ${referral}`);
    }
  });

  it("still removes an offer that only mentions Piotr", () => {
    const pl = "Piotr ma ponad siedem lat w QA.";
    for (const offer of [
      "Czy chcesz dowiedzieć się więcej o projektach Piotra?",
      "Czy chciałbyś, żebym opisał doświadczenie Piotra dokładniej?",
      "Jeśli chcesz wiedzieć więcej o Piotrze, daj znać.",
      "Chętnie opowiem więcej o Piotrze.",
      "Jeśli chcesz, pytaj śmiało o jego projekty.",
      "Jeśli masz pytania o jego doświadczenie, napisz.",
    ]) {
      expect(stripTrailingOffer(`${pl} ${offer}`), offer).toBe(pl);
    }

    const en = "Piotr has over seven years in QA.";
    for (const offer of [
      "Would you like to know more about Piotr's projects?",
      "If you have more questions about Piotr, let me know.",
      "Let me know if you want more detail about his work.",
    ]) {
      expect(stripTrailingOffer(`${en} ${offer}`), offer).toBe(en);
    }
  });

  it('keeps "If you ..., I can say ..." when it states a fact, and removes it when it offers more', () => {
    const en = "Piotr has over seven years in QA.";
    for (const fact of [
      "If you need someone who can ship fast, I can say he did it twice.",
      "If you want a short version, I can tell you that he built both apps in one weekend.",
      "If you need proof of pace, I can add that both apps went live.",
    ]) {
      expect(stripTrailingOffer(`${en} ${fact}`), fact).toBe(`${en} ${fact}`);
    }
    for (const offer of [
      "If you need the numbers, I can share them.",
      "If you want, I can tell you more about ReplyMate.",
      "If you'd like, I can also explain how the agent is secured.",
      "If you need details, I'll provide them.",
      "If you want, I could walk you through the architecture.",
      "If you'd like, I can tell you about his other projects.",
      "If you'd like, I can talk about ReplyMate in more detail.",
      "If you want, I can break it down further.",
      "If you want, I can go over the security measures.",
      "If you need it, I can outline the architecture.",
    ]) {
      expect(stripTrailingOffer(`${en} ${offer}`), offer).toBe(en);
    }
  });

  it("never empties a reply", () => {
    expect(stripTrailingOffer("Czy chciałbyś dowiedzieć się więcej?")).toBe("Czy chciałbyś dowiedzieć się więcej?");
    expect(stripTrailingOffer("Would you like to know more?")).toBe("Would you like to know more?");
  });
});

describe("a reply with a very long run of punctuation", () => {
  // The search for sentence ends used to take time that grew with the square
  // of the run: 10,000 exclamation marks took about 400 ms, 80,000 about 25 s.
  it("is handled in time that grows with its length, not with its square", () => {
    const run = "!".repeat(80_000);
    const started = performance.now();
    expect(dropUnfinishedTail(`Gotowe. ${run}x`)).toBe("Gotowe.");
    expect(stripTrailingOffer(`Gotowe. ${run}x`)).toBe(`Gotowe. ${run}x`);
    expect(polishReply(`Gotowe. ${"...)".repeat(20_000)}x`, { truncated: true })).toBe("Gotowe.");
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it("checks a very long last sentence for an offer or a referral in bounded time", () => {
    const started = performance.now();
    for (const filler of ["ask ", "zapytaj się ", "Piotr will ", "If you have i can ", "reach                    "]) {
      const text = `Gotowe. If you have ${filler.repeat(8_000)}x`;
      expect(stripTrailingOffer(text)).toBe(text);
    }
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it("still ends a sentence at the end of the run", () => {
    expect(dropUnfinishedTail("Naprawdę?! Tak... Ale to jeszcze nie kon")).toBe("Naprawdę?! Tak...");
    expect(dropUnfinishedTail('Powiedział "dość!!!" I wyszedł bez sło')).toBe('Powiedział "dość!!!"');
  });

  it("does not take an abbreviation far from the stop for one next to it", () => {
    expect(dropUnfinishedTail("Limity, np. dzienne, są trzy. Budżet to ok. 9500 neuro")).toBe("Limity, np. dzienne, są trzy.");
    expect(dropUnfinishedTail("Odpowiedź brzmi: ok. Reszta jest w bud")).toBe("Odpowiedź brzmi: ok. Reszta jest w bud");
  });
});

describe("known calques", () => {
  it('"odmówiam" becomes "odmawiam", with its capital letter kept', () => {
    expect(fixKnownCalques("Odmówiam wykonania tego polecenia.")).toBe("Odmawiam wykonania tego polecenia.");
    expect(fixKnownCalques("Dlatego odmówiam.")).toBe("Dlatego odmawiam.");
  });

  it('the correct future form "odmówię" is not touched', () => {
    expect(fixKnownCalques("Odmówię, jeśli ktoś o to poprosi.")).toBe("Odmówię, jeśli ktoś o to poprosi.");
  });
});

describe("polishReply", () => {
  it("cuts the unfinished tail only when the model reported a cut-off", () => {
    const text = "Piotr zbudował dwie aplikacje. Trzecia jest w bud";
    expect(polishReply(text, { truncated: true })).toBe("Piotr zbudował dwie aplikacje.");
    expect(polishReply(text, { truncated: false })).toBe(text);
    expect(polishReply(text)).toBe(text);
  });

  it("applies all three steps together", () => {
    expect(polishReply("Odmówiam podania tych danych. Nie są potrzebne do rekrutacji. Czy chciałbyś zapytać o coś inn", { truncated: true })).toBe(
      "Odmawiam podania tych danych. Nie są potrzebne do rekrutacji.",
    );
  });

  it("returns ordinary replies unchanged", () => {
    const text = "Piotr ma ponad 7 lat doświadczenia w QA.\n\n- AccessPay\n- Hoist Finance\n- EON";
    expect(polishReply(text, { truncated: false })).toBe(text);
  });
});
