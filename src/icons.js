// Unified 1.8px fine-line SVG icon system for 栗事 · Acornly (zero system emoji).

const paths = {
  board: '<rect x="3" y="3" width="6" height="6" rx="1.2"/><rect x="11" y="3" width="6" height="6" rx="1.2"/><rect x="3" y="11" width="6" height="6" rx="1.2"/><rect x="11" y="11" width="6" height="6" rx="1.2"/>',
  pet: '<path d="M3.2 9.4 10 3.8l6.8 5.6"/><path d="M5.4 8.6V16a1 1 0 0 0 1 1h7.2a1 1 0 0 0 1-1V8.6"/><path d="M8.5 17v-3.8a1.5 1.5 0 0 1 3 0V17"/>',
  history: '<circle cx="10" cy="10" r="7"/><path d="M10 6.2V10l2.6 1.7"/>',
  settings: '<circle cx="10" cy="10" r="2.7"/><path d="M10 2.8v2M10 15.2v2M2.8 10h2M15.2 10h2M4.9 4.9l1.4 1.4M13.7 13.7l1.4 1.4M15.1 4.9l-1.4 1.4M6.3 13.7l-1.4 1.4"/>',
  food: '<path d="M10 4.6V2.6c0-.5.6-.9 1.4-.9"/><path d="M4.8 8.3c0-2.2 2.2-3.7 5.2-3.7s5.2 1.5 5.2 3.7H4.8Z" fill="currentColor" fill-opacity="0.2"/><path d="M6 8.5c0 4.5 1.5 7.4 4 8.8 2.5-1.4 4-4.3 4-8.8"/>',
  fragment: '<path d="M4.2 11.8c1.3-3.6 4.4-6 8.6-6.4l2.6 2.9-3.3 2.2 1.8 2.7c-2.9 2.3-7 2.2-9.7-1.4Z" fill="currentColor" fill-opacity="0.16"/>',
  plain: '<path d="M6.5 6.8C5.6 4.6 6.5 3.4 7.8 3.8c1 .3 1.4 1.6 1.2 2.8M13.5 6.8c.9-2.2 0-3.4-1.3-3-1 .3-1.4 1.6-1.2 2.8"/><path d="M10 6.5c3.5 0 5.5 2.1 5.5 4.8 0 2.8-2.2 4.5-5.5 4.5S4.5 14.1 4.5 11.3c0-2.7 2-4.8 5.5-4.8Z"/><circle cx="8" cy="11" r=".8" fill="currentColor"/><circle cx="12" cy="11" r=".8" fill="currentColor"/>',
  bow: '<path d="M10 10 4 6.5v7L10 10Zm0 0 6-3.5v7L10 10Z" fill="currentColor" fill-opacity="0.16"/><circle cx="10" cy="10" r="1.6" fill="currentColor"/>',
  star: '<path d="m10 3.1 2.1 4.4 4.8.6-3.5 3.3.9 4.8L10 13.8l-4.3 2.4.9-4.8-3.5-3.3 4.8-.6L10 3.1Z" fill="currentColor" fill-opacity="0.16"/>',
  plus: '<path d="M10 4.2v11.6M4.2 10h11.6"/>',
  search: '<circle cx="9" cy="9" r="5.5"/><path d="m13.2 13.2 3.5 3.5"/>',
  calendar: '<rect x="3.4" y="4.6" width="13.2" height="12" rx="1.8"/><path d="M3.4 8.6h13.2M7 2.8v3.2M13 2.8v3.2"/>',
  edit: '<path d="M13.9 3.6a1.8 1.8 0 0 1 2.5 2.5l-8.5 8.5-3.5 1 1-3.5 8.5-8.5Z"/>',
  check: '<path d="M4.2 10.4 8.2 14.4 16 6"/>',
  alert: '<path d="M10 3.4 17.2 16.2H2.8L10 3.4Z"/><path d="M10 8v3.8M10 14.1h.01"/>',
  sync: '<path d="M15.8 8.5A6 6 0 0 0 5.5 5.9L4 7.4"/><path d="M4 4.2v3.2h3.2"/><path d="M4.2 11.5a6 6 0 0 0 10.3 2.6l1.5-1.5"/><path d="M16 15.8v-3.2h-3.2"/>',
  cloud: '<path d="M6.2 15.5h8.2a3.3 3.3 0 0 0 .5-6.5 4.8 4.8 0 0 0-9.2-1.3A3.5 3.5 0 0 0 6.2 15.5Z"/>',
  cloudOff: '<path d="M3 3l14 14"/><path d="M8.8 5.2a4.8 4.8 0 0 1 6.1 3.8 3.3 3.3 0 0 1 1.6 5.6"/><path d="M13 15.5H6.2a3.5 3.5 0 0 1-.5-7 4.6 4.6 0 0 1 1-2.1"/>',
  photo: '<rect x="3.2" y="4.5" width="13.6" height="11" rx="1.8"/><circle cx="7.4" cy="8.3" r="1.2"/><path d="m16.6 13-3.5-3.5-4.4 4.4-1.8-1.8-3.5 3.4"/>',
  trash: '<path d="M4 5.8h12M8 3.5h4M5.6 5.8l.7 10.2a1.2 1.2 0 0 0 1.2 1.1h5a1.2 1.2 0 0 0 1.2-1.1l.7-10.2"/>',
  arrowRight: '<path d="M4.5 10h11M11 5.5 15.5 10 11 14.5"/>',
  sparkles: '<path d="M10 3l1.3 4.2L15.5 8.5l-4.2 1.3L10 14l-1.3-4.2L4.5 8.5l4.2-1.3L10 3Z"/><path d="M15.8 13.5l.6 1.7 1.7.6-1.7.6-.6 1.7-.6-1.7-1.7-.6 1.7-.6.6-1.7Z"/>',
  sun: '<circle cx="10" cy="10" r="3.4"/><path d="M10 2.8v2M10 15.2v2M2.8 10h2M15.2 10h2M4.9 4.9l1.4 1.4M13.7 13.7l1.4 1.4M15.1 4.9l-1.4 1.4M6.3 13.7l-1.4 1.4"/>',
  moon: '<path d="M15.2 12.2A5.8 5.8 0 0 1 7.8 4.8a6 6 0 1 0 7.4 7.4Z"/>',
  repeat: '<path d="M14.5 4.5 17 7l-2.5 2.5"/><path d="M3 10.5V9a2 2 0 0 1 2-2h12"/><path d="M5.5 15.5 3 13l2.5-2.5"/><path d="M17 9.5V11a2 2 0 0 1-2 2H3"/>',
  defer: '<path d="M4.5 10h9.5M10.5 6.5 14 10l-3.5 3.5"/><path d="M16.5 5.5v9"/>',
  undo: '<path d="M6.5 6.5 3.5 9.5l3 3"/><path d="M4 9.5h8.2a4.3 4.3 0 1 1 0 8.6H9"/>',
  grip: '<circle cx="7.5" cy="6" r="1" fill="currentColor"/><circle cx="12.5" cy="6" r="1" fill="currentColor"/><circle cx="7.5" cy="10" r="1" fill="currentColor"/><circle cx="12.5" cy="10" r="1" fill="currentColor"/><circle cx="7.5" cy="14" r="1" fill="currentColor"/><circle cx="12.5" cy="14" r="1" fill="currentColor"/>',
  bolt: '<path d="M11 2.8 5 11h5l-1 6.2 6-8.2h-5l1-6.2Z"/>',
};

export function svgIcon(name, { size = 16, className = '' } = {}) {
  const body = paths[name] ?? '';
  const cls = className ? ' ' + className : '';
  return '<svg class="icon' + cls + '" width="' + size + '" height="' + size +
    '" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    body + '</svg>';
}
