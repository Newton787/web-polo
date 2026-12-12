(() => {
  const key = "polo_amazonia_welcome_dismissed";
  const dialog = document.getElementById("welcome-dialog");
  const openButton = document.getElementById("welcome-open");
  const closeButton = document.getElementById("welcome-close");
  const skip = document.getElementById("welcome-skip");
  const status = document.getElementById("welcome-status");
  let storageAvailable = true;
  let dismissed = false;

  function reportStorageError(error) {
    console.warn("Não foi possível salvar a preferência de boas-vindas.", error);
    storageAvailable = false;
    skip.disabled = true;
    status.textContent = "Não foi possível acessar a preferência neste navegador. Você pode continuar para o mapa; a mensagem poderá aparecer novamente.";
    status.hidden = false;
  }

  try {
    dismissed = localStorage.getItem(key) === "true";
  } catch (error) {
    reportStorageError(error);
  }

  function closeWelcome() {
    if (storageAvailable) {
      try {
        if (skip.checked) localStorage.setItem(key, "true");
        else localStorage.removeItem(key);
        dismissed = skip.checked;
      } catch (error) {
        reportStorageError(error);
        return;
      }
    }
    dialog.close();
  }

  openButton.addEventListener("click", () => {
    skip.checked = dismissed;
    dialog.showModal();
  });
  closeButton.addEventListener("click", closeWelcome);
  dialog.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    closeWelcome();
  });
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeWelcome();
  });

  if (!dismissed) dialog.showModal();
})();
