import { renderToStaticMarkup } from 'react-dom/server';

// A toast's description as the text and the links it shows. A message about a
// document elsewhere is drawn with a link to it (lib/runEnd.jsx).
export const drawn = (description) => {
  const box = document.createElement('div');
  box.innerHTML = renderToStaticMarkup(description ?? null);
  return {
    text: [...box.childNodes].map((node) => node.textContent),
    links: [...box.querySelectorAll('a')].map((a) => a.getAttribute('href')),
  };
};
