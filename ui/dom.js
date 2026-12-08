// Every value from outside reaches the page through textContent or setAttribute.
const SVG = 'http://www.w3.org/2000/svg';

function fill(node, attrs, children) {
  for (const [name, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (name === 'onClick') node.addEventListener('click', value);
    else if (name === 'text') node.textContent = value;
    else node.setAttribute(name, value === true ? '' : value);
  }
  node.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

export const h = (tag, attrs = {}, ...children) => fill(document.createElement(tag), attrs, children);
export const s = (tag, attrs = {}, ...children) => fill(
  document.createElementNS(SVG, tag), attrs, children,
);

export const clip = (value, length) => (
  value.length > length ? `${value.slice(0, length - 1)}…` : value
);

export const initials = (name) => name.replace(/\(.*?\)/g, '').split(/[\s-]+/).filter(Boolean)
  .slice(0, 2).map((word) => word[0].toUpperCase()).join('');

export function compact(value) {
  for (const [size, unit] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'k']]) {
    if (value >= size) return `${(value / size).toFixed(value >= size * 100 ? 0 : 1)}${unit}`;
  }
  return String(value);
}

// "New" tokens are the ones not served from the prompt cache.
export const fresh = (use) => use.input + use.output + use.cacheWrite;

export const usageTitle = (use) => `input ${use.input.toLocaleString()} · output ${use.output.toLocaleString()}`
  + ` · cache write ${use.cacheWrite.toLocaleString()} · cache read ${use.cacheRead.toLocaleString()}`
  + ` · ${use.messages.toLocaleString()} replies`;

export function ago(at, now = Date.now()) {
  if (!at) return '';
  const seconds = Math.round((now - at) / 1000);
  const future = seconds < 0;
  const abs = Math.abs(seconds);
  const [value, unit] = abs < 60 ? [abs, 's']
    : abs < 3600 ? [Math.round(abs / 60), 'm']
      : abs < 86400 ? [Math.round(abs / 3600), 'h']
        : [Math.round(abs / 86400), 'd'];
  return future ? `in ${value}${unit}` : `${value}${unit} ago`;
}
