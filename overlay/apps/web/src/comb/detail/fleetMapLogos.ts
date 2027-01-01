const SIZE = 128;

/** The icons under `host`, as images that a canvas can draw at any time. */
export function createLogoLoader(onLoad: () => void) {
  const images = new Map<string, HTMLImageElement>();
  const sources = new Map<string, string>();
  return {
    images,
    /** Reads each `data-provider-logo` in the colors of the applied theme. Cheap when none changed. */
    read: (host: HTMLElement) => {
      for (const slot of host.querySelectorAll<HTMLElement>("[data-provider-logo]")) {
        const key = slot.dataset.providerLogo!;
        const svg = slot.querySelector("svg");
        if (svg === null) continue;
        const copy = svg.cloneNode(true) as SVGSVGElement;
        const copies = [copy, ...copy.querySelectorAll("*")];
        // An image has none of the page's styles, so each color has to be written down.
        for (const [index, element] of [svg, ...svg.querySelectorAll("*")].entries())
          copies[index]!.setAttribute("fill", getComputedStyle(element).fill);
        for (const element of copies)
          for (const name of ["class", "style"]) element.removeAttribute(name);
        copy.setAttribute("width", `${SIZE}`);
        copy.setAttribute("height", `${SIZE}`);
        const source = new XMLSerializer().serializeToString(copy);
        if (sources.get(key) === source) continue;
        sources.set(key, source);
        const image = new Image(SIZE, SIZE);
        image.addEventListener("load", () => {
          if (sources.get(key) !== source) return;
          images.set(key, image);
          onLoad();
        });
        image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`;
      }
    },
  };
}
