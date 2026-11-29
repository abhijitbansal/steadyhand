// One test per rule the stage 6 fix round added to submission.js, so each can be shown to fail when the rule is taken out
// (the reviewer's whole table is in submission-table.test.js).
import { describe, expect, it } from "vitest";
import { isSubmissionSignal, submissionSignals } from "../src/submission.js";

const hit = (input) => isSubmissionSignal(input);
const quiet = (input) => expect(submissionSignals(input)).toEqual([]);

describe("the address: a segment is one signal word and filler, nothing else", () => {
  it.each([
    ["https://x.test/thank-you", "thank"],
    ["https://x.test/thanks-for-applying", "thanks"],
    ["https://x.test/applyConfirmation", "confirmation"],
    ["https://x.test/jobApplicationSubmitted", "submitted"],
    ["https://x.test/application-submitted-successfully", "submitted"],
  ])("%s signals (%s)", (url, word) => {
    expect(hit({ url })).toMatchObject({ source: "url", word });
  });

  it.each([
    ["a job slug that holds a signal word", "https://x.test/jobs/123-order-confirmation-specialist"],
    ["a job slug with thank", "https://x.test/jobs/thank-you-card-designer"],
    ["a step called confirmation of details", "https://x.test/apply/confirmation-of-details"],
    ["confirmed is not a signal (an email link says it too)", "https://x.test/en-US/External/confirmed?token=abc"],
    ["a confirmed camelCase segment", "https://x.test/emailConfirmed"],
  ])("%s does not", (_name, url) => quiet({ url }));

  it("a review step before /submitted is the way to the confirmation, not a reason to ignore it; before /complete it still is", () => {
    expect(hit({ url: "https://x.test/apply/review/submitted" })).toMatchObject({ word: "submitted" });
    quiet({ url: "https://x.test/apply/review/complete" });
    quiet({ url: "https://x.test/account-creation/complete" });
  });

  it("a list of applications is a dashboard: neither its status filter nor a segment under it signals", () => {
    quiet({ url: "https://x.test/candidate/applications?status=submitted" });
    quiet({ url: "https://x.test/profile/applications/submitted" });
    quiet({ url: "https://x.test/dashboard?status=success" });
    quiet({ url: "https://x.test/my-jobs?status=submitted" });
    expect(hit({ url: "https://x.test/candidate/apply?status=submitted" })).toMatchObject({ word: "submitted" });
  });
});

describe("the query: per parameter, and never an address the page will go to", () => {
  it.each([
    ["redirect", "https://x.test/apply?redirect=%2Fcareers%2Fthank-you"],
    ["returnUrl", "https://x.test/apply?returnUrl=https://x.test/apply/confirmation"],
    ["return_to", "https://x.test/apply?return_to=%2Fthanks"],
    ["next", "https://x.test/apply?next=/thanks"],
    ["continue", "https://x.test/apply?continue=thank-you"],
    ["callback", "https://x.test/apply?callback=confirmation"],
    ["url", "https://x.test/apply?url=thank-you"],
    ["a value that is a path under another key", "https://x.test/apply?where=%2Fthank-you"],
    ["a step", "https://x.test/apply?step=confirmation"],
  ])("%s is not read", (_name, url) => quiet({ url }));

  it("reads the value (status=success), and the key when it is not false (submitted=true)", () => {
    expect(hit({ url: "https://x.test/apply?career_ns=job_application_confirmation" })).toMatchObject({ word: "confirmation", where: "query" });
    expect(hit({ url: "https://x.test/apply?submitted=true" })).toMatchObject({ word: "submitted" });
    quiet({ url: "https://x.test/apply?submitted=false" });
    quiet({ url: "https://x.test/apply?submitted=0" });
  });
});

describe("a title that is only Thank you, and a title with a full phrase", () => {
  it.each([
    "Thank you",
    "Thanks!",
    "(1) Thank you | Acme",
    "(12) Thanks - Acme Careers",
    "Thank you for applying",
    "Thank you for your application - Acme",
    "Thank you for applying - Senior Account Director",
    "Application submitted | Code Review Lead",
    "Application confirmation - Talent Profile",
  ])("%j is a signal", (title) => expect(hit({ title })).toMatchObject({ source: "title" }));

  it.each([
    "Thank you for registering",
    "Thank you for signing up",
    "Thank you for joining our Talent Community",
    "Thanks for subscribing!",
    "Thank you for creating your account",
    "Thank you | Talent Community",
    "Thank you for your interest",
    "Thanksgiving",
  ])("%j is not", (title) => quiet({ title }));
});

describe("text: a phrase that finishes, not one that describes", () => {
  it.each([
    "Thank you for submitting your application",
    "Thank you for submitting.",
    "You have successfully applied to this job.",
    "Successfully submitted",
    "Application received.",
    "Your submission was received",
    "Your application has been received and will be reviewed by the team.",
  ])("%j is a signal", (text) => expect(hit({ text })).toMatchObject({ source: "text" }));

  it.each([
    "Thank you for submitting your profile. Complete the remaining steps.",
    "Thank you for submitting your email address.",
    "Your application is submitted only when you click Submit.",
    "Your application is sent to the hiring team when you press Submit.",
    "Your submission is complete once all required fields are filled.",
    "Your resume was successfully submitted for parsing.",
    "Your resume was successfully submitted.",
    "Note: application sent to the recruiter includes your resume.",
    "Successfully applied computer vision to manufacturing quality.",
    "Director AI  Status: Application Received",
    "Status: Application Submitted",
  ])("%j is not", (text) => quiet({ text }));

  it("only the words right after the phrase count: a condition far away in the same sentence does not veto", () => {
    const far = `Your application has been submitted ${"and we thank you for the time you took to complete it, ".repeat(2)}we will write when we can.`;
    expect(hit({ text: far })).toMatchObject({ source: "text" });
  });

  it("only the words right before the phrase count: a condition far back does not veto", () => {
    const text = `Jobs you can browse ${"a".repeat(45)} Your application has been submitted.`;
    expect(hit({ text })).toMatchObject({ source: "text" });
  });
});

describe("the text is not judged on a page the address or the title says is something else", () => {
  const TEXT = "Thank you for applying! Complete your profile to stand out.";

  it("an address with a profile, an account or a review step in it", () => {
    quiet({ url: "https://x.test/complete-profile", text: TEXT });
    quiet({ url: "https://x.test/apply/review", text: TEXT });
    expect(hit({ url: "https://x.test/apply", text: TEXT })).toMatchObject({ source: "text" });
  });

  it("a short title that is a review step, a profile or an account", () => {
    quiet({ title: "Review", text: TEXT });
    quiet({ title: "Complete your profile", text: TEXT });
    quiet({ title: "Create account", text: TEXT });
  });

  it("a long job title with an account word in it is a page title, not a step", () => {
    expect(hit({ title: "Senior Account Director, AI Transformation @ Acme", text: TEXT })).toMatchObject({ source: "text" });
  });
});
