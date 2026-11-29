/**
 * Copies of the Python lists the record route validates against. field-enums.test.ts reads jobfinder/validate.py and
 * jobfinder/model.py and fails when a list here drifts from them.
 */
export const FIELD_TYPES = ["text", "select", "react-select", "typeahead", "checkbox", "radio", "file", "date", "textarea"] as const;
export const FIELD_SOURCES = ["bank", "user", "generated", "assumed"] as const;
export const COVER_MODES = ["file", "pasted", "none"] as const;
export const ATS_VENDORS = [
  "greenhouse", "ashby", "lever", "workday", "smartrecruiters", "icims", "taleo", "oracle",
  "successfactors", "avature", "linkedin", "custom",
] as const;

/** The extension's widget vocabulary for fill-plan input (jobfinder/fillplan.py matches these exact lowercase names). */
export const WIDGETS = ["text", "textarea", "select", "radio", "checkbox", "file", "react-select", "typeahead", "date", "unknown"] as const;
