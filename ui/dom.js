// Every value from the server reaches the page through textContent or setAttribute.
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
