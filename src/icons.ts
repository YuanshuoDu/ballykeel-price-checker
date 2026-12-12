const strokes = {
  print: 'M6 9V3h12v6M6 17H3V9h18v8h-3M6 14h12v7H6zM17 11.5h1',
  tag: 'M3 3h10l9 9-10 10-9-9zM8 8h.1M7 8a1 1 0 1 1 2 0 1 1 0 0 1-2 0',
  box: 'M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5',
  coupon: 'M3 5h18v5a2 2 0 0 0 0 4v5H3v-5a2 2 0 0 0 0-4zM10 5v2m0 4v2m0 4v2',
  pin: 'M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 1 1 16 0ZM15 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  cart: 'M2 3h3l3 13h11l3-9H6M10 20a1 1 0 1 1-2 0 1 1 0 1 1 2 0M20 20a1 1 0 1 1-2 0 1 1 0 1 1 2 0',
  orders: 'M5 3h14v18l-3.5-2-3.5 2-3.5-2L5 21zM9 8h6M9 12h6',
  user: 'M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21a8 7 0 0 1 16 0',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  signOut: 'M10 4H4v16h6m-1-8h12m-5-5 5 5-5 5',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
  upload: 'M12 16V4m-5 5 5-5 5 5M4 15v5h16v-5',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 5v2',
  Brakes: 'M17.5 4a9.5 9.5 0 1 0 2.5 13M16 3l-2 4q4 1 4 7l4 1Q23 6 16 3ZM16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM12 12h.01M5 12h.01M12 19h.01',
  Filters: 'M5 6v12c0 4 14 4 14 0V6M5 6c0-4 14-4 14 0S5 10 5 6ZM9 12v5m3-5v5m3-5v5',
  Electrical: 'M2 7h20v13H2zM5 7V4h4v3m6 0V4h4v3M5 13h4m6 0h4m-2-2v4',
  Engine: 'M5 8h3l2-2h6v3h2v3h2V9h2v10h-2v-3h-2v3H9l-3-3H5zM2 9v8m0-4h3m8-7V3M9 3h8',
  Exhaust: 'M2 8h5m10 8h5M8 5h8l2 2v10l-2 2H8l-2-2V7zm2 3v8m4-8v8',
  Suspension: 'M6 3h12M6 21h12m-10-4 9-2-10-3 10-3-9-2M12 3v3m0 12v3',
  Transmission: 'M7 3h10v3l3 2-1 3 2 3-3 2-1 4h-3l-2 2-3-2H6l-1-4-3-2 2-3-1-3 4-2zM16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0Z',
  Wipers: 'M2 7q10-5 20 0l-4 12q-6-3-12 0zM12 17l-5-7m-2 2 5-4',
  Other: 'M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5',
};

export function icon(name: keyof typeof strokes) {
  return `<svg class="icon" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${strokes[name]}"/></svg>`;
}
