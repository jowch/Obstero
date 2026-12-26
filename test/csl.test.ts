import { test } from "node:test";
import assert from "node:assert/strict";
import { ZoteroError, articleLink, linkText, onlyUnreachable, shortReference, year } from "../src/csl.ts";
import { bothFailed } from "../src/router.ts";

test("link text is first author, journal abbreviation, year", () => {
  assert.equal(
    linkText({
      id: "x",
      author: [{ family: "Lee", given: "E." }, { family: "Wong" }],
      "container-title": "Nature Communications",
      journalAbbreviation: "Nat Commun",
      issued: { "date-parts": [["2019", 3, 4]] },
    }),
    "Lee, Nat Commun, 2019",
  );
});

test("link text falls back to short or full container title and skips empty parts", () => {
  assert.equal(
    linkText({ id: "x", author: [{ literal: "WHO" }], "container-title-short": "Lancet", issued: { literal: "c. 1999" } }),
    "WHO, Lancet, 1999",
  );
  assert.equal(linkText({ id: "x", editor: [{ family: "Ng" }], "container-title": "Book" }), "Ng, Book");
  assert.equal(linkText({ id: "x", title: "Anonymous report" }), "Anonymous report");
});

test("year reads date-parts before literal dates", () => {
  assert.equal(year({ id: "x", issued: { "date-parts": [[2016, 11]] } }), "2016");
  assert.equal(year({ id: "x" }), "");
});

test("a year BCE, which Zotero 11 sends as a negative number, reads as BCE", () => {
  const plato = { id: "x", author: [{ literal: "Plato" }], title: "Apology", issued: { "date-parts": [[-399]] } };
  assert.equal(year(plato), "399 BCE");
  assert.equal(linkText(plato), "Plato, 399 BCE");
  assert.equal(shortReference(plato), "Plato. Apology. 399 BCE.");
  assert.equal(year({ id: "x", issued: { "date-parts": [["-0399"]] } }), "399 BCE");
});

test("article link goes to the DOI resolver and keeps the full DOI as its title", () => {
  assert.deepEqual(articleLink({ id: "x", DOI: "10.1073/pnas.2112226119", URL: "https://www.pnas.org/x" }), {
    href: "https://doi.org/10.1073/pnas.2112226119",
    title: "doi:10.1073/pnas.2112226119",
  });
  assert.deepEqual(articleLink({ id: "x", DOI: "10.1002/(SICI)1097-0258<1::AID>3.0.CO;2-8" }), {
    href: "https://doi.org/10.1002/(SICI)1097-0258%3C1::AID%3E3.0.CO;2-8",
    title: "doi:10.1002/(SICI)1097-0258<1::AID>3.0.CO;2-8",
  });
});

test("article link strips a doi: or resolver prefix that was stored in the DOI field", () => {
  for (const DOI of ["doi:10.1/abc", " https://doi.org/10.1/abc ", "http://dx.doi.org/10.1/abc", "https://www.doi.org/10.1/abc"]) {
    assert.deepEqual(articleLink({ id: "x", DOI }), { href: "https://doi.org/10.1/abc", title: "doi:10.1/abc" });
  }
});

test("article link keeps every character of the DOI, encoded once", () => {
  const DOI = "10.1002/(SICI)1521-3773(19980420)37:7<988::AID-ANIE988>3.0.CO;2-#";
  const link = {
    href: "https://doi.org/10.1002/(SICI)1521-3773(19980420)37:7%3C988::AID-ANIE988%3E3.0.CO;2-%23",
    title: `doi:${DOI}`,
  };
  assert.deepEqual(articleLink({ id: "x", DOI }), link);
  assert.deepEqual(articleLink({ id: "x", DOI: `https://doi.org/${encodeURIComponent(DOI)}` }), link);
  // Not valid percent-encoding: taken as it is.
  assert.equal(articleLink({ id: "x", DOI: "https://doi.org/10.1/50%" })?.href, "https://doi.org/10.1/50%25");
  assert.equal(articleLink({ id: "x", DOI: "https://doi.org/10.1/abc?utm_source=x#top" })?.href, "https://doi.org/10.1/abc");
});

test("article link falls back to an http(s) URL, and is absent otherwise", () => {
  assert.deepEqual(articleLink({ id: "x", DOI: " ", URL: "https://example.org/paper" }), {
    href: "https://example.org/paper",
    title: "https://example.org/paper",
  });
  assert.equal(articleLink({ id: "x", URL: "javascript:alert(1)" }), null);
  assert.equal(articleLink({ id: "x", URL: "file:///etc/passwd" }), null);
  assert.equal(articleLink({ id: "x" }), null);
});

test("short reference lists up to three authors, title, journal and year", () => {
  assert.equal(
    shortReference({
      id: "x",
      author: [{ family: "Lee" }, { family: "Fulan" }, { family: "Wong" }, { family: "Ferguson" }],
      title: "Mapping membrane activity using <i>machine learning</i>",
      "container-title": "Proceedings of the National Academy of Sciences",
      journalAbbreviation: "PNAS",
      issued: { "date-parts": [[2016, 11]] },
    }),
    "Lee, Fulan, Wong et al. Mapping membrane activity using machine learning. PNAS (2016).",
  );
});

test("short reference keeps a title's own end mark and leaves out empty parts", () => {
  assert.equal(
    shortReference({ id: "x", editor: [{ literal: "WHO" }], title: "Is it safe?", issued: { literal: "c. 1999" } }),
    "WHO. Is it safe? 1999.",
  );
  assert.equal(shortReference({ id: "x" }), "Untitled.");
});

test("only Zotero not answering is something to wait out; a refusal, also from zotero.org, is to fix", () => {
  assert.equal(onlyUnreachable(new ZoteroError("Could not reach Zotero.", "unreachable")), true);
  assert.equal(onlyUnreachable(new ZoteroError("Zotero returned 400: unknown style", "http")), false);
  assert.equal(onlyUnreachable(new ZoteroError("Turn on the local API.", "api-off")), false);
  assert.equal(onlyUnreachable(bothFailed(new ZoteroError("Could not reach Zotero's web API.", "unreachable"))), true);
  for (const web of [
    new ZoteroError("Zotero's web API refused the API key.", "api-off"),
    new ZoteroError("Your Zotero API key can't read this group library.", "http", 403),
    new ZoteroError("Zotero's web API returned 400: Invalid style", "http", 400),
  ]) {
    const both = bothFailed(web) as ZoteroError;
    assert.equal(both.kind, "unreachable", "still retried when the app is back");
    assert.equal(onlyUnreachable(both), false, web.message);
  }
  assert.equal(onlyUnreachable(new Error("boom")), false);
});
