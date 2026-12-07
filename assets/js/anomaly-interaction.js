export function prioritizeHexClicks(map, isActive, hitTest, select, onMiss) {
  const container = map.getContainer();
  for (const type of ["click", "dblclick"]) {
    container.addEventListener(type, (event) => {
      if (!isActive() || event.button !== 0 || map.dragging?.moved() ||
          event.target.closest(".leaflet-control, .leaflet-popup, .leaflet-tooltip")) return;
      const hit = hitTest(map.mouseEventToLatLng(event));
      if (!hit) {
        if (type === "click") onMiss();
        return;
      }
      if (type === "click") select(hit);
      else event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  }
}
