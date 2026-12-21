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

  it("never empties a reply", () => {
    expect(stripTrailingOffer("Czy chciałbyś dowiedzieć się więcej?")).toBe("Czy chciałbyś dowiedzieć się więcej?");
    expect(stripTrailingOffer("Would you like to know more?")).toBe("Would you like to know more?");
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
