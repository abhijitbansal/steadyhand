// The reviewer's signal-case table for the stage 6 fix round (measured with probe scripts over submission.js). Every row says
// what the page should be: P = a confirmation (a signal), N = not one, ? = not decided (the row is listed, not asserted; the
// ones that stay non-detections are written up in docs/local/follow-ups.md section 14).
import { describe, expect, it } from "vitest";
import { submissionSignals } from "../src/submission.js";

const SF = "https://career5.successfactors.com/career";

// [label, expected, input]
const TABLE = [
  ["GH confirmation path", "P", { url: "https://job-boards.greenhouse.io/acme/jobs/4012345/confirmation" }],
  ["GH legacy boards confirmation", "P", { url: "https://boards.greenhouse.io/acme/jobs/4012345/confirmation" }],
  ["GH embed confirmation", "P", { url: "https://boards.greenhouse.io/embed/job_app/confirmation?for=acme&token=4012345" }],
  ["GH form w/ gh_src", "N", { url: "https://boards.greenhouse.io/acme/jobs/4012345?gh_src=thankyou123" }],
  ["GH text thank you", "P", { text: "Thank you for applying.\nYour application has been received." }],
  ["Lever /thanks", "P", { url: "https://jobs.lever.co/acme/1b2c3d4e-aaaa-bbbb-cccc-1234567890ab/thanks" }],
  ["Lever apply form", "N", { url: "https://jobs.lever.co/acme/1b2c3d4e-aaaa-bbbb-cccc-1234567890ab/apply" }],
  ["Lever text", "P", { text: "Application submitted!\nThanks for applying to Acme." }],
  ["Ashby same url, text", "P", { url: "https://jobs.ashbyhq.com/acme/9f0e/application", text: "Thank you for applying\nWe'll be in touch." }],
  ["Ashby title only same url", "?", { url: "https://jobs.ashbyhq.com/acme/9f0e/application", title: "Senior Director, AI @ Acme" }],
  ["Workday applyManually", "N", { url: "https://acme.wd5.myworkdayjobs.com/en-US/External/job/Springfield-MI/Director-AI_R123/apply/applyManually" }],
  ["Workday createAccount", "N", { url: "https://acme.wd5.myworkdayjobs.com/en-US/External/job/X_R1/apply/createAccount", title: "Create Account" }],
  ["Workday text Thank you for creating account", "N", { text: "Thank you for creating an account. Please verify your email." }],
  ["Workday title Thank you for registering", "N", { title: "Thank you for registering" }],
  ["Title Thank you for signing up", "N", { title: "Thank you for signing up" }],
  ["Title Thank you for joining our talent community", "N", { title: "Thank you for joining our Talent Community" }],
  ["Title Thanks for subscribing (job alerts)", "N", { title: "Thanks for subscribing!" }],
  ["Text thank you for submitting your profile", "N", { text: "Thank you for submitting your profile. Complete the remaining steps." }],
  ["Text thank you for submitting your email", "N", { text: "Thank you for submitting your email address. Check your inbox to confirm." }],
  ["Workday confirm email path", "N", { url: "https://acme.wd5.myworkdayjobs.com/en-US/External/confirm-email?token=abc" }],
  ["Workday /confirmed after verify link (same tab)", "N", { url: "https://acme.wd5.myworkdayjobs.com/en-US/External/confirmed?token=abc" }],
  ["Workday account-confirmed", "N", { url: "https://acme.wd5.myworkdayjobs.com/en-US/External/account-confirmed" }],
  ["Workday text Application Submitted heading", "P", { text: "Application Submitted\nYou can track your application in Candidate Home." }],
  ["Workday candidate home status list", "N", { text: "My Applications\nDirector AI  Status: Application Received\nManager  Status: Application Submitted" }],
  ["SF host only", "N", { url: `${SF}?company=acme&career_ns=job_listing&navBarLevel=JOB_SEARCH` }],
  ["SF host .eu job_application", "N", { url: "https://career2.successfactors.eu/career?company=acme&career_ns=job_application&career_job_req_id=123" }],
  ["SF job_application_confirmation(assumed)", "P", { url: `${SF}?company=acme&career_ns=job_application_confirmation&career_job_req_id=123` }],
  ["SF my profile", "N", { url: `${SF}?company=acme&navBarLevel=MY_PROFILE` }],
  ["iCIMS form", "N", { url: "https://careers-acme.icims.com/jobs/1234/director-ai/job?mode=submit_apply&iis=Job+Board" }],
  ["iCIMS confirm mode (assumed)", "P", { url: "https://careers-acme.icims.com/jobs/1234/director-ai/candidate?mode=apply_confirmation" }],
  ["iCIMS login", "N", { url: "https://careers-acme.icims.com/jobs/1234/director-ai/login" }],
  ["SmartRecruiters form", "N", { url: "https://jobs.smartrecruiters.com/oneclick-ui/company/Acme/publication/abc-123?dcr_ci=Acme" }],
  ["SmartRecruiters text", "P", { text: "Thank you for applying!\nWe have received your application for Director AI." }],
  ["Taleo review & submit", "N", { url: "https://acme.taleo.net/careersection/2/jobapply.ftl?lang=en&job=123", title: "Job Application - Review and Submit" }],
  ["Taleo thank you title", "P", { url: "https://acme.taleo.net/careersection/2/jobapply.ftl?lang=en&job=123", title: "Thank You" }],
  ["Jobvite confirmation path (assumed)", "P", { url: "https://jobs.jobvite.com/acme/job/oAbC1fwq/apply/confirmation" }],
  ["Jobvite camel applyConfirmation", "P", { url: "https://jobs.jobvite.com/acme/job/oAbC1fwq/applyConfirmation" }],
  ["BambooHR text", "P", { url: "https://acme.bamboohr.com/careers/123", text: "Application submitted!\nThank you for your interest." }],
  ["Rippling success path (assumed)", "P", { url: "https://ats.rippling.com/acme/jobs/uuid/apply/success" }],
  ["Rippling apply", "N", { url: "https://ats.rippling.com/acme/jobs/uuid/apply?step=1" }],
  ["Review your application title", "N", { title: "Review your application" }],
  ["Submit your application title", "N", { title: "Submit your application" }],
  ["Submit your application text", "N", { text: "Submit your application" }],
  ["Application summary title", "N", { title: "Application summary" }],
  ["Application summary path", "N", { url: "https://x.example/apply/application-summary" }],
  ["Review & submit path", "N", { url: "https://x.example/apply/review-and-submit" }],
  ["Confirm details step path", "N", { url: "https://x.example/apply/confirm" }],
  ["Confirmation-of-details pre-submit step", "N", { url: "https://x.example/apply/confirmation-of-details" }],
  ["Pre-submit step=confirmation (confirm your info)", "N", { url: "https://x.example/apply?step=confirmation" }],
  ["complete-profile", "N", { url: "https://x.example/complete-profile" }],
  ["step=success-stories", "N", { url: "https://x.example/careers?step=success-stories" }],
  ["/success-stories", "N", { url: "https://x.example/careers/success-stories" }],
  ["customer-success-manager slug", "N", { url: "https://jobs.lever.co/acme/customer-success-manager" }],
  ["successfactors in host", "N", { url: "https://thankyou.successfactors.com/apply" }],
  ["host thankyou", "N", { url: "https://thank-you.acme.com/careers/apply" }],
  ["query redirect to thank-you page (pre-submit)", "N", { url: "https://x.example/apply?redirect=%2Fcareers%2Fthank-you" }],
  ["query returnUrl confirmation (login step)", "N", { url: "https://x.example/signin-step?returnUrl=https://x.example/apply/confirmation" }],
  ["query next=/thanks on form", "N", { url: "https://x.example/apply?next=/thanks" }],
  ["submitted=false", "N", { url: "https://x.example/apply?submitted=false" }],
  ["submitted=true", "P", { url: "https://x.example/apply?submitted=true" }],
  ["status=complete", "P", { url: "https://x.example/apply?status=complete" }],
  ["hash route thank-you", "P", { url: "https://x.example/careers#/jobs/1/thank-you" }],
  ["hash non-route #thanks", "?", { url: "https://x.example/careers#thanks" }],
  ["job slug with Confirmation word", "N", { url: "https://x.example/jobs/123-order-confirmation-specialist" }],
  ["job slug with thank", "N", { url: "https://x.example/jobs/thank-you-card-designer" }],
  ["french text", "?", { text: "Merci d'avoir postulé. Votre candidature a bien été envoyée." }],
  ["german title", "?", { title: "Vielen Dank für Ihre Bewerbung" }],
  ["spanish path gracias", "?", { url: "https://x.example/aplicar/gracias" }],
  ["Cyrillic a lookalike in text", "N", { text: "аpplication submitted" }],
  ["Fullwidth text", "P", { text: "Ａｐｐｌｉｃａｔｉｏｎ ｓｕｂｍｉｔｔｅｄ" }],
  ["ZWSP inside phrase", "?", { text: "Thank\u200b you for applying" }],
  ["NBSP inside phrase", "P", { text: "Thank\u00a0you for applying" }],
  ["Text with preceding nav w/ 'can' same line", "?", { text: "Jobs you can apply to   Thank you for applying!" }],
  ["Text heading after 'when ready' no newline", "?", { text: "Careers home Find a role when you are ready Application submitted" }],
  ["Conditional FAQ", "N", { text: "What happens after my application is submitted? We review it." }],
  ["'only when you click' sentence", "N", { text: "Your application is submitted only when you click Submit." }],
  ["'is sent to' sentence", "N", { text: "Your application is sent to the hiring team when you press Submit." }],
  ["Resume upload toast", "N", { text: "Your resume was successfully submitted for parsing." }],
  ["Pre-submit: application sent to recruiter info", "N", { text: "Note: application sent to the recruiter includes your resume." }],
  ["Disclaimer: submission complete requires", "N", { text: "Your submission is complete once all required fields are filled." }],
  ["Title job w/ Account (real confirmation)", "P", { title: "Thank you for applying - Senior Account Director" }],
  ["Title job w/ Review in name", "P", { title: "Application submitted | Code Review Lead" }],
  ["Title confirmation + profile word", "P", { title: "Application confirmation - Talent Profile" }],
  ["Title Thank you (tab title w/ count)", "P", { title: "(1) Thank you | Acme" }],
  ["URL /done", "?", { url: "https://x.example/apply/done" }],
  ["URL /submit (pre-submit)", "N", { url: "https://x.example/apply/submit" }],
  ["URL /application-received", "P", { url: "https://x.example/application-received" }],
  ["URL /apply/review/submitted", "P", { url: "https://x.example/apply/review/submitted" }],
  ["URL /profile/applications/submitted (dashboard)", "N", { url: "https://x.example/profile/applications/submitted" }],
  ["URL dashboard ?status=submitted", "N", { url: "https://x.example/candidate/applications?status=submitted" }],
  ["very long text w/ phrase at 150k", "P", { text: `${"x ".repeat(75000)}. Application submitted` }],
  ["very long text w/ phrase at 250k", "?", { text: `${"x ".repeat(125000)}. Application submitted` }],
];

// probe2.mjs / reuse.mjs: pages whose text echoes a confirmation phrase without being one
const ECHO = [
  ["Workday review step echoing experience", { url: "https://acme.wd5.myworkdayjobs.com/en-US/External/job/X_R1/apply/applyManually", title: "Review", text: "Review\nMy Experience\nDirector, AI\nSuccessfully applied computer vision to manufacturing quality at scale.\nSubmit" }],
  ["Review page echoing an answer 'my application was sent'", { text: "Review your application\nHow did you hear about us?\nA friend told me my application would be read; my last application was sent via referral." }],
  ["Pre-submit page: 'Has your application been submitted elsewhere?' question", { text: "Has your application been submitted to another Acme team? Yes / No" }],
  ["Profile completion after a true submit", { url: "https://x.example/complete-profile", title: "Complete your profile", text: "Thank you for applying! Complete your profile to stand out." }],
];

const decided = TABLE.filter(([, expected]) => expected !== "?");

describe("the reviewer's table: what a page is", () => {
  it.each(decided)("%s -> %s", (_label, expected, input) => {
    expect(submissionSignals(input).length > 0 ? "P" : "N").toBe(expected);
  });

  it("runs every decided row (a row cannot be dropped silently)", () => {
    expect(decided.length).toBeGreaterThanOrEqual(80);
    expect(decided.filter(([, expected]) => expected === "N").length).toBeGreaterThanOrEqual(45);
    expect(decided.filter(([, expected]) => expected === "P").length).toBeGreaterThanOrEqual(25);
  });
});

describe("pages that echo a confirmation phrase", () => {
  it.each(ECHO)("%s is not a signal", (_label, input) => {
    expect(submissionSignals(input).map((s) => s.id)).toEqual([]);
  });
});

describe("kept non-detections (written up in follow-ups section 14): these stay quiet on purpose", () => {
  it.each([
    ["non-English text", { text: "Merci d'avoir postulé. Votre candidature a bien été envoyée." }],
    ["non-English title", { title: "Vielen Dank für Ihre Bewerbung" }],
    ["a zero-width space inside the phrase", { text: "Thank\u200b you for applying" }],
    ["a phrase past the 200000 character probe cap", { text: `${"x ".repeat(125000)}. Application submitted` }],
    ["a phrase after a condition word on the same line (no break between them)", { text: "Careers home Find a role when you are ready Application submitted" }],
  ])("%s", (_name, input) => {
    expect(submissionSignals(input)).toEqual([]);
  });
});
