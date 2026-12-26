// A tilted B with a separate stroke for the conducting baton.
export function brandMark(className = "") {
  return `<svg xmlns="http://www.w3.org/2000/svg" class="${className}" width="100%" height="100%" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="3.7" aria-hidden="true">
    <path d="M4 26.5 11.3 5.5M17 5.5h5.3c8 0 5.3 10.1-2.6 10.1h-6.3m5.1 0c9.2 0 6.2 10.9-1.7 10.9H10"/>
  </svg>`;
}
