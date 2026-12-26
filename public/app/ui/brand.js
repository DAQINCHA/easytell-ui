// The favicon and the interface share the same E-shaped speech bubble.
export function brandMark(className = "") {
  return `<svg class="brand-mark ${className}" viewBox="0 0 32 32" aria-hidden="true">
    <use href="/assets/icons/favicon.svg#easytell"/>
  </svg>`;
}
