/* Sample upload: one row per thing worth testing. Listed names are public
   designations or office-holders; the last three are made up and should be clear. */
window.SAMPLE_ROWS = [
  ["Name", "Type"],
  ["Rosneft", "Company"],               // sanctioned company
  ["Bank Melli Iran", "Company"],       // sanctioned bank
  ["Владимир Путин", "Person"],         // non-Latin script
  ["Vladmir Putin", "Person"],          // misspelling
  ["Narendra Modi", "Person"],          // PEP
  ["Ursula von der Leyen", "Person"],   // PEP
  ["Saudi Aramco", "Company"],          // ownership and officers
  ["Siemens AG", "Company"],            // GLEIF parent / subsidiaries
  ["Riverside Bakery LLC", "Company"],
  ["Greenfield Orchard Consulting", "Company"],
  ["Tessaly Quennerworth", "Person"]
];
// FATF lists after the October 2026 plenary. They change in February, June and October:
// https://www.fatf-gafi.org/en/countries/black-and-grey-lists.html
window.FATF = {
  asOf: "October 2026",
  black: ["kp", "ir", "mm"],
  grey: ["ao", "bo", "ba", "cm", "ht", "iq", "ke", "kw", "la", "lb", "np", "pg", "ss", "sy", "ve", "vn", "ye", "vg"]
};
