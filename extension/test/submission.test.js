import { describe, expect, it } from "vitest";
import { addressDigest, isSubmissionSignal, submissionSignals } from "../src/submission.js";

const hit = (input, opts) => isSubmissionSignal(input, opts);
const ids = (input) => submissionSignals(input).map((s) => s.id);

describe("isSubmissionSignal: the page address", () => {
  it.each([
    ["https://boards.greenhouse.io/acme/jobs/101/confirmation", "confirmation"],
    ["https://job-boards.greenhouse.io/acme/jobs/101/thank-you", "thank"],
    ["https://jobs.lever.co/acme/abc/thanks", "thanks"],
    ["https://jobs.ashbyhq.com/acme/abc/application/submitted", "submitted"],
    ["https://careers.example.test/apply/thankyou", "thankyou"],
    ["https://careers.example.test/apply/application_received", "received"],
    ["https://careers.example.test/apply/Success", "success"],
    ["https://careers.example.test/apply/complete", "complete"],
    ["https://careers.example.test/apply?status=success", "success"],
    ["https://careers.example.test/apply?submitted=1", "submitted"],
    ["https://careers.example.test/app#/thank-you", "thank"],
    ["https://careers.example.test/app#!/application-submitted", "submitted"],
    ["https://careers.example.test/%74hank-you", "thank"], // percent-encoded segment
  ])("%s is a signal (%s)", (url, word) => {
    expect(hit({ url })).toMatchObject({ source: "url", word });
  });

  it("says where in the address the word was", () => {
    expect(hit({ url: "https://x.test/thanks" }).where).toBe("path");
    expect(hit({ url: "https://x.test/a?status=success" }).where).toBe("query");
    expect(hit({ url: "https://x.test/a#/thanks" }).where).toBe("hash");
  });

  it.each([
    ["the host is never searched: thankyou in the host", "https://thankyou.example.test/apply/1"],
    ["the host is never searched: success in a subdomain", "https://success.example.test/jobs/1"],
    ["a SuccessFactors host", "https://career8.successfactors.com/career?company=acme&career_job_req_id=12"],
    ["a SuccessFactors host, other TLD", "https://career8.successfactors.eu/sfcareer/jobreqcareerpvt?jobId=1"],
    ["complete-profile", "https://careers.example.test/complete-profile"],
    ["complete-your-profile", "https://careers.example.test/account/complete-your-profile"],
    ["?step=success-stories", "https://careers.example.test/about?step=success-stories"],
    ["customer-success", "https://careers.example.test/customer-success"],
    ["email confirmation step", "https://careers.example.test/email-confirmation"],
    ["confirmed email", "https://careers.example.test/verify/confirmed-email"],
    ["account creation complete", "https://careers.example.test/account-creation/complete"],
    ["create account success", "https://careers.example.test/create-account?step=success"],
    ["register", "https://careers.example.test/register/thanks-for-registering"],
    ["password reset", "https://careers.example.test/password/reset-complete"],
    ["review step", "https://careers.example.test/apply/review"],
    ["review your application", "https://careers.example.test/apply/review-your-application"],
    ["submit your application", "https://careers.example.test/apply/submit-your-application"],
    ["submit", "https://careers.example.test/apply/submit"],
    ["the apply form itself", "https://boards.greenhouse.io/acme/jobs/101"],
    ["a tracking parameter", "https://boards.greenhouse.io/acme/jobs/101?utm_campaign=thank-you-email"],
    ["a tracking parameter", "https://boards.greenhouse.io/acme/jobs/101?utm_content=thank-you&gh_src=confirmation"],
    ["a job slug with a weak word", "https://careers.example.test/jobs/456-customer-success-manager"],
    ["a form step named confirmation (confirm your details)", "https://careers.example.test/apply?step=confirmation"],
    ["a weak word beside other words", "https://careers.example.test/apply/received-offers-list"],
    ["an explicit false flag", "https://careers.example.test/apply?submitted=false"],
    ["a longer word: successfactors is not success", "https://careers.example.test/successfactors-info"],
    ["not a URL", "not a url"],
    ["a non-http URL", "chrome://thank-you"],
    ["empty", ""],
  ])("%s is not a signal", (_name, url) => {
    expect(hit({ url })).toBeNull();
  });

  it("a signal in one segment is not cancelled by a disqualifier in another", () => {
    expect(hit({ url: "https://x.test/account/apply/thank-you" })).toMatchObject({ word: "thank" });
    expect(hit({ url: "https://x.test/account/applications/thank-you" })).toBeNull(); // a list of applications
  });
});

describe("isSubmissionSignal: the title and the page text", () => {
  it.each([
    "Application submitted",
    "Application Submitted - Acme Careers",
    "Your application has been submitted",
    "Application received | Acme",
    "Thank you for applying",
    "Thanks for applying to Acme",
    "Thank you for your application",
    "Thank you",
    "Thanks!",
    "Application confirmation",
  ])("the title %j is a signal", (title) => {
    expect(hit({ title })).toMatchObject({ source: "title" });
  });

  it.each([
    "Your application has been submitted. We will be in touch.",
    "Thank you for applying! We have received your application and will review it.",
    "We've received your application.",
    "Application received.",
    "You have successfully applied to this job.",
    "Successfully submitted",
    "Thank you for submitting your application",
    "Your submission was received",
  ])("the text %j is a signal", (text) => {
    expect(hit({ text })).toMatchObject({ source: "text" });
  });

  it.each([
    "Submit your application",
    "Submit Your Application | Acme",
    "Review your application",
    "Review your application before you submit",
    "Apply for this job",
    "Senior Engineer - Acme Careers",
    "Email confirmation",
    "Confirm your email address",
    "Create your account",
    "Account created",
    "Complete your profile",
    "Customer success stories",
    "Thank you for your interest",
    "Application form",
    "Verify your email to continue",
  ])("the title %j is not a signal", (title) => {
    expect(hit({ title })).toBeNull();
  });

  it.each([
    "Submit your application",
    "Please review your application before you submit it.",
    "Once your application has been submitted you will get an email.",
    "After you submit, we will confirm that we have received your application.",
    "When your application is received, a recruiter will look at it.",
    "If your application has been submitted you can check its status in your account.",
    "Before your application is submitted, make sure the details are right.",
    "Your application will be received by the hiring team once you press the button.",
  ])("the text %j is not a signal (a pre-submit page)", (text) => {
    expect(hit({ text })).toBeNull();
  });

  it("a conditional word in an EARLIER sentence does not hide a real confirmation", () => {
    expect(hit({ text: "If you need help, write to us. Your application has been submitted." })).toMatchObject({ source: "text" });
  });

  it("a title with an account or email word never counts", () => {
    expect(hit({ title: "Thank you for creating your account" })).toBeNull();
    expect(hit({ title: "Email confirmation - thank you" })).toBeNull();
  });

  it("matches whole phrases only: a word inside another word is not a match", () => {
    expect(hit({ text: "reapplication submittedness" })).toBeNull();
    expect(hit({ title: "Thanksgiving menu" })).toBeNull();
  });

  it("is case-insensitive, folds curly apostrophes and extra white space", () => {
    expect(hit({ text: "WE’VE   RECEIVED\t YOUR APPLICATION" })).toMatchObject({ source: "text" });
  });

  it("a line break is a sentence break: a condition on the line above does not hide the confirmation below it", () => {
    expect(hit({ text: "Review the details before you continue\nYour application has been submitted" })).toMatchObject({ source: "text" });
    expect(hit({ text: "Your application has been\nsubmitted" })).toBeNull(); // a phrase split across blocks is not one phrase
  });

  it("looks at a long text without hanging and finds a phrase far into it", () => {
    const text = `${"lorem ipsum dolor. ".repeat(5000)}Your application has been submitted.`;
    expect(hit({ text })).toMatchObject({ source: "text" });
  });
});

describe("isSubmissionSignal: which signal, and ignoring the ones that were already there", () => {
  it("returns the address signal before the title before the text, with a stable id", () => {
    const all = { url: "https://x.test/thank-you", title: "Application submitted", text: "Thank you for applying" };
    expect(hit(all)).toMatchObject({ source: "url", id: "url:path:thank" });
    expect(hit({ ...all, url: "https://x.test/a" })).toMatchObject({ source: "title", id: "title:application submitted" });
    expect(hit({ ...all, url: "https://x.test/a", title: "Apply" })).toMatchObject({ source: "text", id: "text:thank you for applying" });
  });

  it("submissionSignals lists every signal; the ids are what a watcher stores as its baseline", () => {
    expect(ids({ url: "https://x.test/thank-you?status=success", title: "Thank you", text: "We have received your application" })).toEqual([
      "url:path:thank", "url:query:success", "title:thank you", "text:received your application",
    ]);
  });

  it("ignores the keys it is told to, and reports the next signal instead", () => {
    const input = { url: "https://x.test/thank-you", title: "Application submitted" };
    const [address, title] = submissionSignals(input);
    expect(hit(input, { ignore: new Set([address.key]) })).toMatchObject({ source: "title" });
    expect(hit(input, { ignore: new Set([address.key, title.key]) })).toBeNull();
    expect(hit(input, { ignore: [address.key, title.key] })).toBeNull(); // a list works as well as a Set
  });

  it("an address signal is ignored only at the address it was seen at: the same word at another address is news", () => {
    const seen = submissionSignals({ url: "https://x.test/apply?status=success" }).map((s) => s.key);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(/^url:query:success@[0-9a-f]+$/);
    expect(hit({ url: "https://x.test/apply?status=success" }, { ignore: seen })).toBeNull();
    expect(hit({ url: "https://x.test/apply/step-2?status=success" }, { ignore: seen })).toMatchObject({ word: "success" });
  });

  it("the digest of an address ignores the host and a trailing slash, and tells paths and queries apart", () => {
    expect(addressDigest("https://a.test/x/y?z=1")).toBe(addressDigest("https://b.test/x/y/?z=1"));
    expect(addressDigest("https://a.test/x/y?z=1")).not.toBe(addressDigest("https://a.test/x/y?z=2"));
    expect(addressDigest("https://a.test/x/y")).not.toBe(addressDigest("https://a.test/x/z"));
    expect(addressDigest("https://a.test/#/one")).not.toBe(addressDigest("https://a.test/#/two"));
    expect(addressDigest("https://a.test/x#section")).toBe(addressDigest("https://a.test/x")); // an in-page anchor is not a page
    expect(addressDigest("chrome://x")).toBe("");
    expect(addressDigest(5)).toBe("");
  });

  it("a signal that was already on the page before the fill started is ignored; a new one is not", () => {
    const before = submissionSignals({ url: "https://x.test/apply?status=success", title: "Thank you for your interest" }).map((s) => s.key);
    expect(before).toHaveLength(1);
    expect(hit({ url: "https://x.test/apply?status=success" }, { ignore: new Set(before) })).toBeNull();
    expect(hit({ url: "https://x.test/apply/confirmation?status=success" }, { ignore: new Set(before) })).toMatchObject({ word: "confirmation" });
  });

  it("describes the signal in words that never echo the page address or text", () => {
    const signal = hit({ url: "https://x.test/thank-you?token=abc123" });
    expect(signal.describe).toBe("the page address has “thank” in its path");
    expect(JSON.stringify(signal)).not.toContain("abc123");
    expect(hit({ title: "Application submitted" }).describe).toBe("the page title says “application submitted”");
    expect(hit({ text: "Thank you for applying" }).describe).toBe("the page says “thank you for applying”");
  });

  it("is pure: the same input gives the same answer and the input is not changed", () => {
    const input = Object.freeze({ url: "https://x.test/thanks", title: "t", text: "x" });
    expect(hit(input)).toEqual(hit(input));
  });

  it("tolerates missing, odd and non-string parts", () => {
    expect(hit({})).toBeNull();
    expect(hit()).toBeNull();
    expect(hit({ url: 5, title: null, text: { a: 1 } })).toBeNull();
  });
});
