// One pictogram per hazard class, in the ISO 7010 shape that class carries on a real sign:
// yellow triangle = warning, blue circle = mandatory gear, green square = escape route, red square = fire.
const K = "#16201e";
const tri = (g) => `<path d="M24 4 46 43H2z" fill="#f9a800" stroke="${K}" stroke-width="3" stroke-linejoin="round"/>${g}`;
const box = (fill, g) => `<rect x="2" y="2" width="44" height="44" rx="3" fill="${fill}"/>${g}`;
const GLYPH = {
  machine_unsafe: tri(`<g fill="none" stroke="${K}" stroke-width="3"><circle cx="24" cy="28" r="5.500"/><path d="M24 18.500v3M24 34.500v3M14.500 28h3M30.500 28h3M17.300 21.300l2.200 2.200M28.500 32.500l2.200 2.200M17.300 34.700l2.200-2.200M28.500 23.500l2.200-2.200"/></g>`),
  unsafe_load: tri(`<g fill="${K}"><path d="M20 15h8v7h-8zM19 23h9v7h-9zM17 31h10v7H17z"/><path d="M30 24h2.500v14H30z"/></g>`),
  outside_walkway: tri(`<g fill="${K}"><circle cx="24" cy="17.500" r="2.600"/><path d="M22 21.500h4v8h-4z"/></g><path d="M23 29l-3 8M25 29l3 8M13 39l3-7M35 39l-3-7" stroke="${K}" stroke-width="2.200" stroke-linecap="round" fill="none"/>`),
  vehicle_pedestrian: tri(`<g fill="${K}"><path d="M14 36v-7h4v-7h7l3 7v7z"/><path d="M29.500 20h2v14h5v2h-7z"/></g><g fill="#f9a800"><path d="M20 24h3.700l1.800 5H20z"/></g><g fill="${K}" stroke="#f9a800"><circle cx="17.500" cy="37" r="2.800"/><circle cx="25.500" cy="37" r="2.800"/></g>`),
  spill: tri(`<g fill="${K}"><path d="M24 15c4 6 5.500 8.500 5.500 11a5.500 5.500 0 0 1-11 0c0-2.500 1.500-5 5.500-11z"/><ellipse cx="24" cy="36.500" rx="11" ry="2.500"/></g>`),
  working_at_height: tri(`<g stroke="${K}" stroke-width="2.200" stroke-linecap="round" fill="none"><path d="M20 38 23 21M28 38 25 21M20.700 34h6.600M21.400 30h5.200M22 26h4"/></g><circle cx="24" cy="16" r="2.800" fill="${K}"/>`),
  electrical: tri(`<path d="M27 14 16.500 29H23l-2.500 10L32 24h-6.500z" fill="${K}"/>`),
  ppe_missing: `<circle cx="24" cy="24" r="22" fill="#005387"/><g fill="#fff"><path d="M12 23a12 11 0 0 1 24 0h2v3H10v-3z"/><path d="M15 28h18c0 6-4 11-9 11s-9-5-9-11z"/></g><path d="M24 12v9" stroke="#005387" stroke-width="2"/>`,
  blocked_exit: box("#237f52", `<path d="M25 9h14v30H25z" fill="#fff"/><path d="M7 24h12M14 18l6 6-6 6" stroke="#fff" stroke-width="3.500" fill="none"/><path d="m28 20 8 8m0-8-8 8" stroke="#9b2423" stroke-width="3"/>`),
  fire_smoke: box("#9b2423", `<path d="M25 7c2 7 11 11 11 21a12 12 0 0 1-24 0c0-5 3-8 5-11 1 3 2 4 4 5 0-6 1-11 4-15z" fill="#fff"/><path d="M24 26c3 4 5 5 5 8a5 5 0 0 1-10 0c0-3 3-4 5-8z" fill="#9b2423"/>`),
};
export const sign = (cls) => `<svg viewBox="0 0 48 48" aria-hidden="true">${GLYPH[cls] ?? ""}</svg>`;
