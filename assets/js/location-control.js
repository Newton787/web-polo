export function initLocationControl(map, L, button, status, bounds) {
  const allowedBounds = L.latLngBounds(bounds);
  let marker;
  let accuracyCircle;

  function showStatus(message) {
    status.textContent = message;
    status.hidden = false;
  }

  function clearLocation() {
    if (marker) map.removeLayer(marker);
    if (accuracyCircle) map.removeLayer(accuracyCircle);
    marker = null;
    accuracyCircle = null;
  }

  button.addEventListener("click", () => {
    clearLocation();
    if (!window.isSecureContext || !navigator.geolocation) {
      showStatus("Localização indisponível. Use HTTPS e um navegador com suporte à localização.");
      return;
    }

    button.disabled = true;
    showStatus("Obtendo localização. Autorize o acesso no navegador, se solicitado.");
    const finish = () => { button.disabled = false; };
    try {
      navigator.geolocation.getCurrentPosition((position) => {
        finish();
        const { latitude, longitude, accuracy } = position.coords;
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
            !Number.isFinite(accuracy) || accuracy < 0 ||
            latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
          showStatus("Não foi possível exibir a localização: posição ou precisão inválida.");
          return;
        }
        const latlng = L.latLng(latitude, longitude);
        if (!allowedBounds.contains(latlng)) {
          showStatus("Sua localização está fora da área coberta pelo mapa.");
          return;
        }
        if (!map.getPane("locationPane")) {
          const pane = map.createPane("locationPane");
          pane.style.zIndex = "650";
          pane.style.pointerEvents = "none";
        }
        accuracyCircle = L.circle(latlng, {
          pane: "locationPane", radius: Math.max(accuracy, 1),
          color: "#38bdf8", weight: 1, fillOpacity: 0.12, interactive: false,
        }).addTo(map);
        marker = L.circleMarker(latlng, {
          pane: "locationPane", radius: 7, color: "#fff", weight: 2,
          fillColor: "#168bd2", fillOpacity: 1, interactive: false,
        }).addTo(map);
        map.fitBounds(accuracyCircle.getBounds(), { padding: [45, 45], maxZoom: 15 });
        const precision = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 }).format(Math.max(1, Math.ceil(accuracy)));
        showStatus(`Localização aproximada · precisão informada: ±${precision} m. Toque novamente para atualizar.`);
      }, (error) => {
        finish();
        const messages = {
          1: "Acesso à localização negado. Verifique a permissão no navegador.",
          2: "Não foi possível determinar sua localização. Verifique o GPS do aparelho.",
          3: "A localização demorou demais. Tente novamente.",
        };
        showStatus(messages[error.code] || "Não foi possível obter sua localização. Tente novamente.");
      }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
    } catch (error) {
      finish();
      console.error("Erro ao solicitar localização.", error);
      showStatus("Não foi possível solicitar sua localização neste navegador.");
    }
  });
}
