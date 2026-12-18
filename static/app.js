let map;
let activeInfoWindow = null;
let googleMapsLoadPromise;
let markers = [];
let optimizeResultsMap = null;
let optimizeRouteOverlays = [];
let lastOptimizeResults = null;
let activeTab = "convert";
let progressIntervalId = null;
let progressContext = null;

const ROUTE_MAP_COLORS = [
  "#2563eb",
  "#dc2626",
  "#16a34a",
  "#9333ea",
  "#ea580c",
  "#0891b2",
  "#be185d",
  "#65a30d",
  "#7c3aed",
  "#c2410c",
];

function formatDriveDuration(totalSeconds) {
  const seconds = Math.max(0, Math.round(totalSeconds));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainingSeconds = seconds % 60;
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${remainingSeconds}s`;
  }
  return `${remainingSeconds}s`;
}

function formatElapsedDuration(ms) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes > 0) {
    return `${minutes}m ${seconds}s`;
  }
  return `${seconds}s`;
}

function estimateOptimizeSeconds(stopCount, routeCount) {
  return Math.min(300, Math.max(30, 15 + stopCount + routeCount * 10));
}

function showProgress({ title, message, estimateSeconds = 30, steps = [] }) {
  hideProgress(false);

  const panel = document.getElementById("appProgress");
  const titleEl = document.getElementById("appProgressTitle");
  const messageEl = document.getElementById("appProgressMessage");
  const elapsedEl = document.getElementById("appProgressElapsed");
  const barEl = document.getElementById("appProgressBar");

  titleEl.textContent = title;
  messageEl.textContent = message;
  document.getElementById("progressAnnouncement").textContent = `${title}. ${message}`;
  elapsedEl.textContent = "0s";
  barEl.style.width = "0%";
  panel.classList.remove("hidden");

  progressContext = {
    estimateSeconds,
    steps,
    stepIndex: 0,
    startedAt: Date.now(),
  };

  progressIntervalId = window.setInterval(() => {
    if (!progressContext) {
      return;
    }

    const elapsed = Date.now() - progressContext.startedAt;
    elapsedEl.textContent = formatElapsedDuration(elapsed);

    const ratio = Math.min(
      0.95,
      elapsed / (progressContext.estimateSeconds * 1000)
    );
    barEl.style.width = `${Math.round(ratio * 100)}%`;

    if (progressContext.steps.length > 0) {
      const stepDuration =
        (progressContext.estimateSeconds * 1000) / progressContext.steps.length;
      const nextIndex = Math.min(
        progressContext.steps.length - 1,
        Math.floor(elapsed / stepDuration)
      );
      if (nextIndex !== progressContext.stepIndex) {
        progressContext.stepIndex = nextIndex;
        updateProgressMessage(progressContext.steps[nextIndex]);
      }
    }
  }, 250);
}

function updateProgressMessage(message) {
  document.getElementById("appProgressMessage").textContent = message;
  document.getElementById("progressAnnouncement").textContent = message;
}

function completeProgress(message) {
  document.getElementById("appProgressBar").style.width = "100%";
  if (message) {
    updateProgressMessage(message);
  }
}

function hideProgress(resetBar = true) {
  if (progressIntervalId !== null) {
    window.clearInterval(progressIntervalId);
    progressIntervalId = null;
  }
  progressContext = null;
  document.getElementById("appProgress").classList.add("hidden");
  if (resetBar) {
    document.getElementById("appProgressBar").style.width = "0%";
  }
}

function setButtonLoading(buttonId, isLoading) {
  const button = document.getElementById(buttonId);
  if (!button) {
    return;
  }
  button.disabled = isLoading;
  button.classList.toggle("is-loading", isLoading);
}

const TAB_LABELS = {
  convert: "Convert Blob to Addresses",
  plot: "Plot Addresses on Map",
  optimize: "Optimize Route",
  map: "Map View",
  results: "Optimized Route Results",
};

const API_KEY_CONFIG = {
  openai: { configSection: "openai", inputId: "openaiApiKey" },
  googleMapsGeo: { configSection: "google", inputId: "googleMapsGeoApiKey" },
  googleMapsJs: { configSection: "google", inputId: "googleMapsJsApiKey" },
  ors: { configSection: "ors", inputId: "orsApiKey" },
};

const SIDEBAR_COLLAPSED_KEY = "addressMapper.sidebarCollapsed";
const mobileLayout = window.matchMedia("(max-width: 860px)");
let desktopSidebarCollapsed = false;

function updateSidebar() {
  const shell = document.querySelector(".app-shell");
  const sidebar = document.getElementById("appSidebar");
  const mobileOpen = mobileLayout.matches && shell.classList.contains("sidebar-open");
  const expanded = mobileLayout.matches ? mobileOpen : !desktopSidebarCollapsed;
  shell.classList.toggle("sidebar-open", mobileOpen);
  shell.classList.toggle("sidebar-collapsed", !mobileLayout.matches && !expanded);
  sidebar.inert = !expanded;
  document.querySelector(".app-main").inert = mobileOpen;
  document.getElementById("sidebarBackdrop").hidden = !mobileOpen;
  document.getElementById("sidebarToggle").setAttribute("aria-expanded", String(expanded));
}

function setDesktopSidebarCollapsed(collapsed) {
  desktopSidebarCollapsed = collapsed;
  try {
    localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(collapsed));
  } catch {
    // The sidebar still works when browser storage is unavailable.
  }
  updateSidebar();
}

function openSidebar() {
  if (mobileLayout.matches) {
    document.querySelector(".app-shell").classList.add("sidebar-open");
    updateSidebar();
    document.querySelector(".tab-bar--sidebar [aria-selected='true']").focus();
  } else {
    setDesktopSidebarCollapsed(false);
    document.getElementById("sidebarCollapse").focus();
  }
}

function closeMobileSidebar({ restoreFocus = true } = {}) {
  const shell = document.querySelector(".app-shell");
  if (!shell.classList.contains("sidebar-open")) {
    return;
  }

  shell.classList.remove("sidebar-open");
  updateSidebar();
  if (restoreFocus) {
    document.getElementById("sidebarToggle").focus();
  }
}

function openConfigSection(sectionName) {
  openSidebar();
  document.querySelector(`[data-config-section="${sectionName}"]`).open = true;
}

function initSidebar() {
  const sidebar = document.getElementById("appSidebar");
  const toggle = document.getElementById("sidebarToggle");
  const collapse = document.getElementById("sidebarCollapse");
  const backdrop = document.getElementById("sidebarBackdrop");

  try {
    desktopSidebarCollapsed = localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "true";
  } catch {
    // Use the default expanded desktop layout.
  }
  updateSidebar();

  toggle.addEventListener("click", () => {
    if (mobileLayout.matches || desktopSidebarCollapsed) {
      openSidebar();
    } else {
      setDesktopSidebarCollapsed(true);
    }
  });

  collapse.addEventListener("click", () => {
    if (mobileLayout.matches) {
      closeMobileSidebar();
    } else {
      setDesktopSidebarCollapsed(true);
      toggle.focus();
    }
  });

  backdrop.addEventListener("click", () => closeMobileSidebar());

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      closeMobileSidebar();
    }
  });

  mobileLayout.addEventListener("change", () => {
    const focused = document.activeElement;
    updateSidebar();
    updateTabPanelLabels();
    if ((sidebar.inert && sidebar.contains(focused)) ||
        (mobileLayout.matches && focused.closest(".tab-bar--header"))) {
      toggle.focus();
    } else if (!mobileLayout.matches && focused.closest(".tab-bar--sidebar")) {
      document.querySelector(".tab-bar--header [aria-selected='true']").focus();
    }
  });
}

function getGoogleMapsGeoKey() {
  return document.getElementById("googleMapsGeoApiKey").value.trim();
}

function getApiKeys() {
  return {
    googleMapsGeo: getGoogleMapsGeoKey(),
    googleMapsJs: document.getElementById("googleMapsJsApiKey").value.trim(),
    openai: document.getElementById("openaiApiKey").value.trim(),
    ors: document.getElementById("orsApiKey").value.trim(),
  };
}

const PERSISTED_SETTINGS_KEY = "addressMapper.settings";

function readPersistedSettings() {
  try {
    const raw = localStorage.getItem(PERSISTED_SETTINGS_KEY);
    if (!raw) {
      return null;
    }
    const data = JSON.parse(raw);
    return typeof data === "object" && data ? data : null;
  } catch (error) {
    console.warn("Could not read saved settings:", error);
    return null;
  }
}

function getTruckRouteMode() {
  const truckRouteModeInput = document.getElementById("truckRouteMode");
  return truckRouteModeInput?.value === "cross_city"
    ? "cross_city"
    : "local_delivery";
}

function getTruckRouteModeLabel(mode) {
  return mode === "cross_city"
    ? "Through truck routes (cross-city)"
    : "Local truck routes (deliveries)";
}

function collectPersistedSettings() {
  const mapSection = document.getElementById("optimizeResultsMapSection");
  return {
    openaiApiKey: document.getElementById("openaiApiKey").value,
    googleMapsGeoApiKey: getGoogleMapsGeoKey(),
    googleMapsJsApiKey: document.getElementById("googleMapsJsApiKey").value,
    orsApiKey: document.getElementById("orsApiKey").value,
    optimizeStartInput: document.getElementById("optimizeStartInput").value,
    optimizeEndInput: document.getElementById("optimizeEndInput").value,
    optimizeEndSameAsStart: document.getElementById("optimizeEndSameAsStart").checked,
    truckRouteMode: getTruckRouteMode(),
    optimizeResultsMapHeight: mapSection?.classList.contains(
      "results-map-section--custom-height"
    )
      ? getOptimizeResultsMapHeight()
      : null,
    optimizeResultsMapCustomHeight: Boolean(
      mapSection?.classList.contains("results-map-section--custom-height")
    ),
    optimizeResultsMapExpanded: Boolean(
      mapSection?.classList.contains("results-map-section--expanded")
    ),
  };
}

function savePersistedSettings() {
  try {
    localStorage.setItem(
      PERSISTED_SETTINGS_KEY,
      JSON.stringify(collectPersistedSettings())
    );
  } catch (error) {
    console.warn("Could not save settings:", error);
  }
}

function loadPersistedSettings() {
  const data = readPersistedSettings();
  if (!data) {
    return;
  }

  if (typeof data.openaiApiKey === "string") {
    document.getElementById("openaiApiKey").value = data.openaiApiKey;
  }
  if (typeof data.googleMapsGeoApiKey === "string") {
    document.getElementById("googleMapsGeoApiKey").value = data.googleMapsGeoApiKey;
  }
  if (typeof data.googleMapsJsApiKey === "string") {
    document.getElementById("googleMapsJsApiKey").value = data.googleMapsJsApiKey;
  }
  if (typeof data.orsApiKey === "string") {
    document.getElementById("orsApiKey").value = data.orsApiKey;
  }
  if (typeof data.optimizeStartInput === "string") {
    document.getElementById("optimizeStartInput").value = data.optimizeStartInput;
  }
  if (typeof data.optimizeEndSameAsStart === "boolean") {
    document.getElementById("optimizeEndSameAsStart").checked =
      data.optimizeEndSameAsStart;
  }
  if (typeof data.optimizeEndInput === "string") {
    document.getElementById("optimizeEndInput").value = data.optimizeEndInput;
  }
  if (
    data.truckRouteMode === "local_delivery" ||
    data.truckRouteMode === "cross_city"
  ) {
    document.getElementById("truckRouteMode").value = data.truckRouteMode;
  }
  applyOptimizeResultsMapLayout({
    height: data.optimizeResultsMapHeight,
    customHeight: data.optimizeResultsMapCustomHeight === true,
    expanded: data.optimizeResultsMapExpanded,
  });
}

function bindPersistedSettings() {
  [
    "openaiApiKey",
    "googleMapsGeoApiKey",
    "googleMapsJsApiKey",
    "orsApiKey",
    "optimizeStartInput",
    "optimizeEndInput",
  ].forEach((inputId) => {
    document.getElementById(inputId).addEventListener("input", savePersistedSettings);
  });

  document
    .getElementById("optimizeEndSameAsStart")
    .addEventListener("change", savePersistedSettings);
  document
    .getElementById("truckRouteMode")
    .addEventListener("change", savePersistedSettings);
}

function validateApiKeys(requiredKeys = []) {
  const apiKeys = getApiKeys();
  const missing = requiredKeys.filter((key) => !apiKeys[key]);

  if (missing.length > 0) {
    const labels = {
      googleMapsGeo: "Google Maps Geocoding API key",
      googleMapsJs: "Google Maps JavaScript API key",
      openai: "OpenAI API key",
      ors: "OpenRouteService API key",
    };
    const names = missing.map((key) => labels[key] || key);
    alert(`Please provide the following API keys: ${names.join(", ")}`);

    const firstMissing = missing[0];
    const config = API_KEY_CONFIG[firstMissing];
    if (config) {
      openConfigSection(config.configSection);
      const input = document.getElementById(config.inputId);
      if (input) {
        input.focus();
      }
    }

    return false;
  }

  return true;
}

function updateTabPanelLabels() {
  const location = mobileLayout.matches ? "sidebar" : "header";
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.setAttribute("aria-labelledby", `${location}-${panel.id}`);
  });
}

function initTabs() {
  updateTabPanelLabels();

  document.querySelectorAll(".tab-bar").forEach((tabList) => {
    const tabs = [...tabList.querySelectorAll(".tab")];
    const vertical = tabList.getAttribute("aria-orientation") === "vertical";
    const previous = vertical ? "ArrowUp" : "ArrowLeft";
    const next = vertical ? "ArrowDown" : "ArrowRight";

    tabs.forEach((tab, index) => {
      tab.addEventListener("click", () => switchTab(tab.dataset.tab, {
        focusPanel: vertical,
      }));
      tab.addEventListener("keydown", (event) => {
        const targets = {
          [previous]: (index - 1 + tabs.length) % tabs.length,
          [next]: (index + 1) % tabs.length,
          Home: 0,
          End: tabs.length - 1,
        };
        if (!Object.hasOwn(targets, event.key)) {
          return;
        }
        event.preventDefault();
        tabs.forEach((item) => { item.tabIndex = -1; });
        const target = tabs[targets[event.key]];
        target.tabIndex = 0;
        target.focus();
      });
    });

    tabList.addEventListener("focusout", (event) => {
      if (!tabList.contains(event.relatedTarget)) {
        tabs.forEach((tab) => { tab.tabIndex = tab.dataset.tab === activeTab ? 0 : -1; });
      }
    });
  });
}

function switchTab(tabId, { focusPanel = false } = {}) {
  activeTab = tabId;

  document.querySelectorAll(".tab").forEach((tab) => {
    const isActive = tab.dataset.tab === tabId;
    tab.classList.toggle("active", isActive);
    tab.setAttribute("aria-selected", String(isActive));
    tab.tabIndex = isActive ? 0 : -1;
  });

  const targetPanel = document.getElementById(`tab-${tabId}`);
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    const isActive = panel === targetPanel;
    panel.classList.toggle("active", isActive);
    panel.hidden = !isActive;
  });

  closeMobileSidebar({ restoreFocus: !focusPanel });
  if (focusPanel) {
    targetPanel.focus();
  }

  if (tabId === "map" && map) {
    google.maps.event.trigger(map, "resize");
    if (markers.length > 0) {
      const bounds = new google.maps.LatLngBounds();
      markers.forEach((marker) => bounds.extend(marker.getPosition()));
      map.fitBounds(bounds);
    }
  }

  if (tabId === "results" && optimizeResultsMap) {
    google.maps.event.trigger(optimizeResultsMap, "resize");
    if (optimizeRouteOverlays.length > 0) {
      fitOptimizeResultsMapBounds();
    }
  }

  if (tabId === "results" && lastOptimizeResults && optimizeRouteOverlays.length === 0) {
    renderOptimizedRoutesMap(lastOptimizeResults).catch((error) => {
      console.error("Failed to render optimized route map:", error);
    });
  }

  clearTabBadge(tabId);
}

function setTabBadge(tabId) {
  document
    .querySelectorAll(`.tab[data-tab="${tabId}"] .tab-badge`)
    .forEach((badge) => {
      badge.classList.remove("hidden");
    });
}

function clearTabBadge(tabId) {
  document
    .querySelectorAll(`.tab[data-tab="${tabId}"] .tab-badge`)
    .forEach((badge) => {
      badge.classList.add("hidden");
    });
}

function showResultBanner(bannerId, message, targetTabId) {
  const banner = document.getElementById(bannerId);
  if (!banner) {
    return;
  }

  const link = document.createElement("button");
  link.type = "button";
  link.className = "tab-link";
  link.textContent = `Go to ${TAB_LABELS[targetTabId]} tab`;
  link.addEventListener("click", () => switchTab(targetTabId, { focusPanel: true }));
  banner.replaceChildren(message + " ", link);

  banner.classList.remove("hidden");
  setTabBadge(targetTabId);
}

function hideResultBanner(bannerId) {
  const banner = document.getElementById(bannerId);
  if (banner) {
    banner.classList.add("hidden");
    banner.replaceChildren();
  }
}

function loadGoogleMapsIfNeeded() {
  if (googleMapsLoadPromise) {
    return googleMapsLoadPromise;
  }

  if (!validateApiKeys(["googleMapsJs"])) {
    return Promise.reject(new Error("Google Maps JavaScript API key is required"));
  }

  const url = new URL("https://maps.googleapis.com/maps/api/js");
  url.search = new URLSearchParams({
    key: getApiKeys().googleMapsJs,
    callback: "initMapCallback",
    loading: "async",
  });

  googleMapsLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = url.href;
    script.async = true;
    script.addEventListener("error", () => {
      script.remove();
      delete window.initMapCallback;
      reject(new Error("Failed to load Google Maps. Please check your API key."));
    }, { once: true });

    window.initMapCallback = () => {
      delete window.initMapCallback;
      try {
        map = new google.maps.Map(document.getElementById("map"), getBaseMapOptions());
        resolve();
      } catch (error) {
        script.remove();
        reject(error);
      }
    };

    document.head.appendChild(script);
  }).catch((error) => {
    googleMapsLoadPromise = undefined;
    throw error;
  });

  return googleMapsLoadPromise;
}

function getBaseMapOptions() {
  return {
    center: { lat: 40.8448, lng: -73.8648 },
    zoom: 12,
    styles: [
      {
        featureType: "poi",
        elementType: "labels",
        stylers: [{ visibility: "off" }],
      },
      {
        featureType: "poi",
        elementType: "geometry",
        stylers: [{ visibility: "off" }],
      },
    ],
    mapTypeControl: false,
    streetViewControl: false,
    rotateControl: false,
    gestureHandling: "cooperative",
  };
}

function getRouteMapColor(routeNumber) {
  return ROUTE_MAP_COLORS[(routeNumber - 1) % ROUTE_MAP_COLORS.length];
}

function clearOptimizeRouteOverlays() {
  optimizeRouteOverlays.forEach((overlay) => overlay.setMap(null));
  optimizeRouteOverlays = [];
}

function clearOptimizeResultsMap() {
  clearOptimizeRouteOverlays();
  lastOptimizeResults = null;

  const mapSection = document.getElementById("optimizeResultsMapSection");
  const legend = document.getElementById("optimizeResultsLegend");
  const hint = document.getElementById("optimizeResultsMapHint");

  if (mapSection) {
    mapSection.classList.add("hidden");
  }
  if (legend) {
    legend.replaceChildren();
  }
  if (hint) {
    hint.classList.add("hidden");
  }
}

const OPTIMIZE_MAP_MIN_HEIGHT = 240;

function getOptimizeResultsMapLayout() {
  return document.querySelector(".results-map-layout");
}

function getOptimizeResultsMapHeight() {
  const layout = getOptimizeResultsMapLayout();
  const mapElement = document.getElementById("optimizeResultsMap");
  const heightSource = layout || mapElement;
  if (!heightSource) {
    return null;
  }
  const customHeight = heightSource.style.getPropertyValue("--optimize-map-height");
  if (customHeight) {
    const parsed = parseInt(customHeight, 10);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (mapElement) {
    return Math.round(mapElement.getBoundingClientRect().height) || null;
  }
  return null;
}

function getOptimizeMapMaxHeight() {
  return Math.max(OPTIMIZE_MAP_MIN_HEIGHT, Math.floor(window.innerHeight * 0.9));
}

function clearOptimizeMapCustomHeight() {
  const mapElement = document.getElementById("optimizeResultsMap");
  const mapSection = document.getElementById("optimizeResultsMapSection");
  const layout = getOptimizeResultsMapLayout();
  layout?.style.removeProperty("--optimize-map-height");
  mapElement?.style.removeProperty("--optimize-map-height");
  mapSection?.classList.remove("results-map-section--custom-height");
}

function setOptimizeResultsMapHeight(heightPx, { persist = true, refreshMap = true } = {}) {
  const mapElement = document.getElementById("optimizeResultsMap");
  const mapSection = document.getElementById("optimizeResultsMapSection");
  const layout = getOptimizeResultsMapLayout();
  if (!mapElement || !mapSection) {
    return;
  }

  const clamped = Math.min(
    getOptimizeMapMaxHeight(),
    Math.max(OPTIMIZE_MAP_MIN_HEIGHT, Math.round(heightPx))
  );
  const heightValue = `${clamped}px`;
  if (layout) {
    layout.style.setProperty("--optimize-map-height", heightValue);
  }
  mapElement.style.setProperty("--optimize-map-height", heightValue);
  mapSection.classList.add("results-map-section--custom-height");
  mapSection.classList.toggle(
    "results-map-section--expanded",
    clamped >= Math.floor(window.innerHeight * 0.7)
  );
  updateExpandOptimizeMapButton();

  if (refreshMap && optimizeResultsMap && typeof google !== "undefined") {
    google.maps.event.trigger(optimizeResultsMap, "resize");
  }
  if (persist) {
    savePersistedSettings();
  }
}

function applyOptimizeResultsMapLayout({ height, expanded, customHeight = false } = {}) {
  const mapSection = document.getElementById("optimizeResultsMapSection");
  const mapElement = document.getElementById("optimizeResultsMap");
  if (!mapSection || !mapElement) {
    return;
  }

  clearOptimizeMapCustomHeight();

  if (
    customHeight &&
    typeof height === "number" &&
    Number.isFinite(height) &&
    height > 0
  ) {
    setOptimizeResultsMapHeight(height, { persist: false, refreshMap: false });
  }

  if (typeof expanded === "boolean" && !customHeight) {
    mapSection.classList.toggle("results-map-section--expanded", expanded);
  }

  updateExpandOptimizeMapButton();
}

function updateExpandOptimizeMapButton() {
  const mapSection = document.getElementById("optimizeResultsMapSection");
  const button = document.getElementById("expandOptimizeMapButton");
  if (!button || !mapSection) {
    return;
  }
  const expanded = mapSection.classList.contains("results-map-section--expanded");
  button.textContent = expanded ? "Shrink Map" : "Expand Map";
}

function toggleOptimizeMapExpanded() {
  const mapSection = document.getElementById("optimizeResultsMapSection");
  const mapElement = document.getElementById("optimizeResultsMap");
  if (!mapSection || !mapElement) {
    return;
  }

  const expanding = !mapSection.classList.contains("results-map-section--expanded");
  clearOptimizeMapCustomHeight();
  mapSection.classList.toggle("results-map-section--expanded", expanding);
  updateExpandOptimizeMapButton();
  if (optimizeResultsMap && typeof google !== "undefined") {
    google.maps.event.trigger(optimizeResultsMap, "resize");
    if (expanding && optimizeRouteOverlays.length > 0) {
      fitOptimizeResultsMapBounds();
    }
  }
  savePersistedSettings();
}

function initOptimizeResultsMapResize() {
  const handle = document.getElementById("optimizeResultsMapResizeHandle");
  const mapElement = document.getElementById("optimizeResultsMap");
  if (!handle || !mapElement) {
    return;
  }

  let dragStartY = 0;
  let dragStartHeight = 0;
  let pointerId = null;

  const onPointerMove = (event) => {
    if (pointerId === null || event.pointerId !== pointerId) {
      return;
    }
    const delta = event.clientY - dragStartY;
    setOptimizeResultsMapHeight(dragStartHeight + delta, {
      persist: false,
      refreshMap: true,
    });
  };

  const endDrag = (event) => {
    if (pointerId === null || (event && event.pointerId !== pointerId)) {
      return;
    }
    pointerId = null;
    handle.classList.remove("is-dragging");
    document.body.classList.remove("is-resizing-optimize-map");
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", endDrag);
    window.removeEventListener("pointercancel", endDrag);
    if (optimizeResultsMap && typeof google !== "undefined") {
      google.maps.event.trigger(optimizeResultsMap, "resize");
      if (optimizeRouteOverlays.length > 0) {
        fitOptimizeResultsMapBounds();
      }
    }
    savePersistedSettings();
  };

  handle.addEventListener("pointerdown", (event) => {
    if (event.button != null && event.button !== 0) {
      return;
    }
    event.preventDefault();
    pointerId = event.pointerId;
    dragStartY = event.clientY;
    dragStartHeight = mapElement.getBoundingClientRect().height;
    handle.classList.add("is-dragging");
    document.body.classList.add("is-resizing-optimize-map");
    handle.setPointerCapture?.(event.pointerId);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", endDrag);
    window.addEventListener("pointercancel", endDrag);
  });

  handle.addEventListener("keydown", (event) => {
    const keys = ["ArrowUp", "ArrowDown", "Home", "End"];
    if (!keys.includes(event.key)) {
      return;
    }
    event.preventDefault();
    const current = mapElement.getBoundingClientRect().height;
    const step = event.shiftKey ? 48 : 24;
    const heights = {
      ArrowUp: current - step,
      ArrowDown: current + step,
      Home: OPTIMIZE_MAP_MIN_HEIGHT,
      End: getOptimizeMapMaxHeight(),
    };
    setOptimizeResultsMapHeight(heights[event.key]);
  });

  const updateResizeHandle = () => {
    const height = Math.round(mapElement.getBoundingClientRect().height);
    const min = Math.min(height || OPTIMIZE_MAP_MIN_HEIGHT, OPTIMIZE_MAP_MIN_HEIGHT);
    const max = Math.max(height, getOptimizeMapMaxHeight());
    handle.setAttribute("aria-valuemin", String(min));
    handle.setAttribute("aria-valuemax", String(max));
    handle.setAttribute("aria-valuenow", String(height || min));
    handle.setAttribute("aria-valuetext", `${height || min} pixels`);
  };
  updateResizeHandle();
  new ResizeObserver(updateResizeHandle).observe(mapElement);
  window.addEventListener("resize", updateResizeHandle);
}

function buildNumberedRouteMarkerIcon(color, scale = 16) {
  return {
    path: google.maps.SymbolPath.CIRCLE,
    fillColor: color,
    fillOpacity: 1,
    strokeColor: "#ffffff",
    strokeWeight: 2.5,
    scale,
    labelOrigin: new google.maps.Point(0, 0),
  };
}

function buildRouteMarkerLabel(text) {
  return {
    text: String(text),
    color: "#ffffff",
    fontSize: "13px",
    fontWeight: "700",
  };
}

function getRouteStopLocations(route) {
  if (!Array.isArray(route.ordered_locations) || route.ordered_locations.length < 2) {
    return [];
  }

  return route.ordered_locations.slice(1, -1);
}

function getRoutePathCoordinates(route) {
  if (Array.isArray(route.ordered_coordinates) && route.ordered_coordinates.length) {
    return route.ordered_coordinates.map(([lat, lng]) => ({ lat, lng }));
  }

  if (!Array.isArray(route.ordered_locations)) {
    return [];
  }

  return route.ordered_locations.map((location) => ({
    lat: location.lat,
    lng: location.lng,
  }));
}

function fitOptimizeResultsMapBounds() {
  if (!optimizeResultsMap || optimizeRouteOverlays.length === 0) {
    return;
  }

  const bounds = new google.maps.LatLngBounds();
  optimizeRouteOverlays.forEach((overlay) => {
    if (overlay.getPosition) {
      bounds.extend(overlay.getPosition());
      return;
    }
    if (overlay.getPath) {
      overlay.getPath().forEach((latLng) => bounds.extend(latLng));
    }
  });
  optimizeResultsMap.fitBounds(bounds, 48);
}

function renderOptimizeResultsLegend(data) {
  const legend = document.getElementById("optimizeResultsLegend");
  if (!legend) {
    return;
  }

  const items = [
    `<span class="route-legend__item route-legend__item--depot"><span class="route-legend__swatch"></span>Start / End</span>`,
  ];

  data.routes.forEach((route) => {
    const color = getRouteMapColor(route.route_number);
    items.push(
      `<span class="route-legend__item"><span class="route-legend__swatch" style="background:${color}"></span>Route ${route.route_number} (${route.target_stops} stops)</span>`
    );
  });

  legend.innerHTML = items.join("");
}

async function renderOptimizedRoutesMap(data) {
  const mapSection = document.getElementById("optimizeResultsMapSection");
  const mapHint = document.getElementById("optimizeResultsMapHint");
  if (!mapSection) {
    return;
  }

  lastOptimizeResults = data;
  mapSection.classList.remove("hidden");
  renderOptimizeResultsLegend(data);

  if (!getApiKeys().googleMapsJs) {
    if (mapHint) {
      mapHint.classList.remove("hidden");
    }
    return;
  }

  if (mapHint) {
    mapHint.classList.add("hidden");
  }

  await loadGoogleMapsIfNeeded();

  const mapElement = document.getElementById("optimizeResultsMap");
  if (!optimizeResultsMap) {
    optimizeResultsMap = new google.maps.Map(mapElement, getBaseMapOptions());
  }

  clearOptimizeRouteOverlays();

  const depot = data.depot;
  if (depot?.lat != null && depot?.lng != null) {
    const depotMarker = new google.maps.Marker({
      position: { lat: depot.lat, lng: depot.lng },
      map: optimizeResultsMap,
      title: depot.label || data.depot_label || "Start / End",
      label: buildRouteMarkerLabel("S/E"),
      icon: buildNumberedRouteMarkerIcon("#1f2937", 18),
      zIndex: 1000,
    });

    const depotInfo = new google.maps.InfoWindow({
      content: `<strong>Start / End</strong><br>${escapeHtml(
        depot.label || data.depot_label || "Depot"
      )}`,
    });

    depotMarker.addListener("click", () => {
      if (activeInfoWindow) {
        activeInfoWindow.close();
      }
      depotInfo.open(optimizeResultsMap, depotMarker);
      activeInfoWindow = depotInfo;
    });

    optimizeRouteOverlays.push(depotMarker);
  }

  data.routes.forEach((route) => {
    const color = getRouteMapColor(route.route_number);
    const path = getRoutePathCoordinates(route);

    if (path.length > 1) {
      const polyline = new google.maps.Polyline({
        path,
        geodesic: true,
        strokeColor: color,
        strokeOpacity: 0.9,
        strokeWeight: 4,
        map: optimizeResultsMap,
      });
      optimizeRouteOverlays.push(polyline);
    }

    const stopLocations = getRouteStopLocations(route);

    stopLocations.forEach((location, index) => {
      if (!location || location.lat == null || location.lng == null) {
        return;
      }

      const stopNumber = index + 1;
      const label = route.ordered_stop_labels?.[index] || location.label || `Stop ${stopNumber}`;

      const marker = new google.maps.Marker({
        position: { lat: location.lat, lng: location.lng },
        map: optimizeResultsMap,
        title: `Route ${route.route_number} · Stop ${stopNumber}: ${label}`,
        label: buildRouteMarkerLabel(stopNumber),
        icon: buildNumberedRouteMarkerIcon(color, 16),
        zIndex: 100 + stopNumber,
      });

      const infoWindow = new google.maps.InfoWindow({
        content: `<strong>Route ${route.route_number} · Stop ${stopNumber}</strong><br>${escapeHtml(label)}`,
      });

      marker.addListener("click", () => {
        if (activeInfoWindow) {
          activeInfoWindow.close();
        }
        infoWindow.open(optimizeResultsMap, marker);
        activeInfoWindow = infoWindow;
      });

      optimizeRouteOverlays.push(marker);
    });
  });

  google.maps.event.trigger(optimizeResultsMap, "resize");
  fitOptimizeResultsMapBounds();
}

function escapeHtml(text) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderConvertOutput(addressesText) {
  const output = document.getElementById("convertOutput");
  const lines = addressesText.split("\n").filter((line) => line.trim());

  output.innerHTML = lines
    .map(
      (address, index) =>
        `<div class="convert-output-row"><span class="convert-output-text">${escapeHtml(address)}</span><span class="convert-output-line">${index + 1}</span></div>`
    )
    .join("");
}

async function extractAddresses() {
  if (!validateApiKeys(["openai"])) {
    return;
  }

  const text = document.getElementById("blobInput").value;
  const apiKeys = getApiKeys();

  showProgress({
    title: "Converting addresses",
    message: "Extracting addresses from text...",
    estimateSeconds: 20,
    steps: ["Extracting addresses from text...", "Formatting results..."],
  });
  setButtonLoading("buttonSubmit", true);

  try {
    const response = await fetch("/extract-addresses", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "XMLHttpRequest",
      },
      body: JSON.stringify({
        text: text,
        openai_api_key: apiKeys.openai,
      }),
    });

    if (!response.ok) {
      const errorData = await response.json();
      throw new Error(errorData.error || "Failed to extract addresses");
    }

    const data = await response.json();
    const addresses = data.addresses;

    document.getElementById("addressInput").value = addresses;
    renderConvertOutput(addresses);

    const lineCount = addresses.split("\n").filter((line) => line.trim()).length;
    document.getElementById("convertOutputMeta").textContent =
      `${lineCount} address${lineCount === 1 ? "" : "es"} extracted`;
    document.getElementById("convertOutputSection").classList.remove("hidden");

    setTabBadge("plot");
    updateButtonStates();
    completeProgress("Addresses extracted.");
  } catch (error) {
    console.error("Failed to extract addresses:", error);
    alert(`Error: ${error.message}`);
  } finally {
    hideProgress();
    setButtonLoading("buttonSubmit", false);
  }
}

async function optimizeRoute() {
  if (!validateApiKeys(["googleMapsGeo", "ors"])) {
    return;
  }

  const startAddress = document.getElementById("optimizeStartInput").value.trim();
  const endAddress = document.getElementById("optimizeEndInput").value.trim();
  const addressText = document.getElementById("optimizeInput").value;
  const { valid: stops, invalid } = validateSanitizedAddresses(addressText);

  const endpointInvalid = [];
  if (startAddress && !isSanitizedAddressLine(startAddress)) {
    endpointInvalid.push(`Start: ${startAddress}`);
  }
  if (endAddress && !isSanitizedAddressLine(endAddress)) {
    endpointInvalid.push(`End: ${endAddress}`);
  }

  if (!startAddress || !endAddress) {
    alert("Enter both a start and end address.");
    return;
  }

  if (endpointInvalid.length > 0) {
    alert(formatSanitizedAddressError(endpointInvalid));
    return;
  }

  if (stops.length === 0) {
    alert("Enter at least one stop address.");
    return;
  }

  if (invalid.length > 0) {
    alert(formatSanitizedAddressError(invalid));
    return;
  }

  const routeCapacities = getRouteCapacities();
  const totalStops = stops.length;
  const capacitySum = routeCapacities.reduce((sum, value) => sum + value, 0);
  const splitMode = getSplitMode();
  const numRoutes = getNumRoutes();

  if (splitMode === "manual") {
    if (routeCapacities.length === 0) {
      alert("Enter the number of routes and stops per route.");
      return;
    }

    if (capacitySum !== totalStops) {
      alert(
        `Route capacities must sum to ${totalStops} stops ` +
          `(currently ${capacitySum}). Adjust stops per route.`
      );
      return;
    }
  } else if (totalStops < numRoutes) {
    alert(
      `Need at least ${numRoutes} stops for ${numRoutes} routes ` +
        `(currently ${totalStops}). Add more stop addresses or reduce routes.`
    );
    return;
  }

  const apiKeys = getApiKeys();
  const requestBody = {
    start_address: startAddress,
    end_address: endAddress,
    stops,
    google_maps_geo_api_key: apiKeys.googleMapsGeo,
    ors_api_key: apiKeys.ors,
    split_mode: splitMode,
    num_routes: numRoutes,
    truck_route_mode: getTruckRouteMode(),
  };

  if (splitMode === "manual") {
    requestBody.route_capacities = routeCapacities;
  }

  const estimateSeconds = estimateOptimizeSeconds(totalStops, numRoutes);
  showProgress({
    title: "Optimizing routes",
    message: "Geocoding addresses...",
    estimateSeconds,
    steps: [
      "Geocoding addresses...",
      "Building truck travel-time matrix...",
      "Assigning stops to routes...",
      "Finalizing route order...",
    ],
  });
  setButtonLoading("optimizeSubmit", true);

  try {
    const response = await fetch("/optimize-route", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "XMLHttpRequest",
      },
      body: JSON.stringify(requestBody),
    });

    const data = await response.json();

    if (!response.ok) {
      if (data.invalid_addresses?.length) {
        throw new Error(formatSanitizedAddressError(data.invalid_addresses));
      }
      if (data.geocoding_errors) {
        const failed = data.geocoding_errors
          .map((item) => `${item.address}: ${item.error}`)
          .join("\n");
        throw new Error(`${data.error}\n\n${failed}`);
      }
      throw new Error(data.error || "Failed to optimize route");
    }

    const startLabel = data.start_label || data.depot_label;
    const endLabel = data.end_label || data.depot_label;
    const truckRouteMode = data.truck_route_mode || getTruckRouteMode();

    lastOptimizeResults = {
      ...data,
      start_label: startLabel,
      end_label: endLabel,
      truck_route_mode: truckRouteMode,
      route_order_flipped: false,
    };
    renderOptimizeResults(lastOptimizeResults);

    try {
      await renderOptimizedRoutesMap(lastOptimizeResults);
    } catch (mapError) {
      console.error("Failed to render optimized route map:", mapError);
    }

    const successMessage =
      isBalancedSplitMode(data.split_mode)
        ? `${data.routes.length} routes optimized with balanced total time (drive + stops).`
        : `${data.routes.length} routes optimized successfully.`;

    showResultBanner(
      "optimizeResultBanner",
      successMessage,
      "results"
    );
    completeProgress("Routes optimized.");
  } catch (error) {
    console.error("Failed to optimize route:", error);
    alert(`Error: ${error.message}`);
  } finally {
    hideProgress();
    setButtonLoading("optimizeSubmit", false);
    updateButtonStates();
  }
}

function renderOptimizeResults(data) {
  if (!data?.routes?.length) {
    return;
  }

  const startLabel = data.start_label || data.depot_label;
  const endLabel = data.end_label || data.depot_label;
  const truckRouteMode = data.truck_route_mode || getTruckRouteMode();
  const flipped = Boolean(data.route_order_flipped);
  const totalStops = data.routes.reduce(
    (sum, route) => sum + route.target_stops,
    0
  );
  const minutesPerStop = Math.round((data.stop_service_seconds || 0) / 60);

  const summaryLines = [
    `<p><strong>Start:</strong> ${escapeHtml(startLabel)}</p>`,
    `<p><strong>End:</strong> ${escapeHtml(endLabel)}</p>`,
    `<p><strong>Truck routing:</strong> ${escapeHtml(getTruckRouteModeLabel(truckRouteMode))}</p>`,
    `<p><strong>Total time:</strong> ${escapeHtml(formatDriveDuration(data.total_time_seconds))} (drive ${escapeHtml(formatDriveDuration(data.total_duration_seconds))} + stops ${escapeHtml(formatDriveDuration(data.total_service_seconds))})</p>`,
    `<p><strong>Total distance:</strong> ${escapeHtml(String(data.total_distance_miles))} mi</p>`,
  ];

  if (isBalancedSplitMode(data.split_mode)) {
    summaryLines.push(
      "<p><strong>Split mode:</strong> balanced by total time per route</p>"
    );
  }
  if (flipped) {
    summaryLines.push("<p><strong>Stop order:</strong> reversed (flipped)</p>");
  }

  const routesHtml = data.routes
    .map((route, routeIndex) => {
      const color = getRouteMapColor(route.route_number);
      const header = `Route ${route.route_number} (${route.target_stops} stops · ${formatDriveDuration(route.time_seconds)} total · ${formatDriveDuration(route.duration_seconds)} drive · ${route.distance_miles} mi)`;
      const stopsHtml = (route.ordered_stop_labels || [])
        .map(
          (address, stopIndex) =>
            `<div class="results-route-stop">
              <span class="results-route-stop__num">${stopIndex + 1}</span>
              <span class="results-route-stop__addr">${escapeHtml(address)}</span>
              <button
                type="button"
                class="results-stop-delete"
                data-route-index="${routeIndex}"
                data-stop-index="${stopIndex}"
                aria-label="Remove stop ${stopIndex + 1} from route ${route.route_number}"
                title="Remove stop"
              >&times;</button>
            </div>`
        )
        .join("");

      return `<div class="results-route-group">
        <div class="results-route-group__header" style="border-left-color:${color}">${escapeHtml(header)}</div>
        ${stopsHtml}
      </div>`;
    })
    .join("");

  const listEl = document.getElementById("optimizeOutput");
  listEl.innerHTML = `<div class="results-route-summary">${summaryLines.join("")}</div>${routesHtml}`;

  document.getElementById("optimizeDistance").textContent =
    `${data.routes.length} routes · ${formatDriveDuration(data.total_time_seconds)} total time` +
    (flipped ? " · order flipped" : "") +
    ` · ${minutesPerStop} min × ${totalStops} stops`;

  document.getElementById("resultsEmptyHint").classList.add("hidden");
  document.getElementById("optimizeDistance").classList.remove("hidden");
  document.getElementById("optimizeOutput").classList.remove("hidden");
  document.getElementById("optimizeResultsMapSection").classList.remove("hidden");

  const flipButton = document.getElementById("flipOptimizeOrderButton");
  flipButton.hidden = false;
  flipButton.textContent = flipped ? "Restore Original Order" : "Flip Order";
}

function deleteOptimizeStop(routeIndex, stopIndex) {
  if (!lastOptimizeResults?.routes?.[routeIndex]) {
    return;
  }

  const route = lastOptimizeResults.routes[routeIndex];
  const stopCount = route.ordered_stop_labels?.length ?? 0;
  if (stopCount <= 1) {
    alert("Each route must keep at least one stop.");
    return;
  }

  const stopServiceSeconds = lastOptimizeResults.stop_service_seconds || 0;
  const locationIndex = stopIndex + 1;

  const updatedRoutes = lastOptimizeResults.routes.map((currentRoute, index) => {
    if (index !== routeIndex) {
      return currentRoute;
    }

    return {
      ...currentRoute,
      ordered_stop_labels: currentRoute.ordered_stop_labels.filter(
        (_, stopIdx) => stopIdx !== stopIndex
      ),
      ordered_locations: (currentRoute.ordered_locations || []).filter(
        (_, locIdx) => locIdx !== locationIndex
      ),
      ordered_coordinates: (currentRoute.ordered_coordinates || []).filter(
        (_, coordIdx) => coordIdx !== locationIndex
      ),
      target_stops: currentRoute.target_stops - 1,
      service_seconds: Math.max(0, (currentRoute.service_seconds || 0) - stopServiceSeconds),
      time_seconds: Math.max(0, (currentRoute.time_seconds || 0) - stopServiceSeconds),
    };
  });

  lastOptimizeResults = {
    ...lastOptimizeResults,
    routes: updatedRoutes,
    total_service_seconds: Math.max(
      0,
      (lastOptimizeResults.total_service_seconds || 0) - stopServiceSeconds
    ),
    total_time_seconds: Math.max(
      0,
      (lastOptimizeResults.total_time_seconds || 0) - stopServiceSeconds
    ),
  };

  renderOptimizeResults(lastOptimizeResults);
  renderOptimizedRoutesMap(lastOptimizeResults).catch((error) => {
    console.error("Failed to re-render route map after stop removal:", error);
  });
  showResultBanner(
    "optimizeResultBanner",
    "Stop removed from route.",
    "results"
  );
}

function reverseRouteMiddle(items) {
  if (!Array.isArray(items) || items.length < 3) {
    return Array.isArray(items) ? [...items] : items;
  }
  const middle = items.slice(1, -1).reverse();
  return [items[0], ...middle, items[items.length - 1]];
}

function flipOptimizeRouteOrder() {
  if (!lastOptimizeResults?.routes?.length) {
    return;
  }

  lastOptimizeResults = {
    ...lastOptimizeResults,
    route_order_flipped: !lastOptimizeResults.route_order_flipped,
    routes: lastOptimizeResults.routes.map((route) => ({
      ...route,
      ordered_stop_labels: (route.ordered_stop_labels || []).toReversed(),
      ordered_locations: reverseRouteMiddle(route.ordered_locations),
      ordered_coordinates: reverseRouteMiddle(route.ordered_coordinates),
    })),
  };

  renderOptimizeResults(lastOptimizeResults);
  renderOptimizedRoutesMap(lastOptimizeResults).catch((error) => {
    console.error("Failed to re-render flipped route map:", error);
  });
  showResultBanner(
    "optimizeResultBanner",
    lastOptimizeResults.route_order_flipped
      ? "Stop order flipped on all routes (last stop is now stop 1)."
      : "Original optimized stop order restored.",
    "results"
  );
}

const SANITIZED_ADDRESS_RE =
  /^.+,\s*[^,]+,\s*[A-Z]{2}(?:\s+\d{5}(?:-\d{4})?)?\s*$/i;
const LEADING_NUMBER_RE = /^\s*\d+[.)]\s*/;
const APT_IN_ADDRESS_RE =
  /(?:,\s*(?:Apt|Apartment|Unit|Ste|Suite|Rm|Room)\.?\s*#?\s*[\w-]+|\s+(?:Apt|Apartment|Unit|Ste|Suite|Rm|Room)\.?\s*#?\s*[\w-]+|\s+#\s*[\w-]+)/i;

function isSanitizedAddressLine(line) {
  if (LEADING_NUMBER_RE.test(line)) {
    return false;
  }
  if (APT_IN_ADDRESS_RE.test(line)) {
    return false;
  }
  return SANITIZED_ADDRESS_RE.test(line);
}

function validateSanitizedAddresses(text) {
  const valid = [];
  const invalid = [];

  for (const line of text.split("\n")) {
    const stripped = line.trim();
    if (!stripped) {
      continue;
    }
    if (isSanitizedAddressLine(stripped)) {
      valid.push(stripped);
    } else {
      invalid.push(stripped);
    }
  }

  return { valid, invalid };
}

function formatSanitizedAddressError(invalidAddresses) {
  const preview = invalidAddresses.slice(0, 5).join("\n");
  const suffix =
    invalidAddresses.length > 5
      ? `\n...and ${invalidAddresses.length - 5} more`
      : "";
  return (
    "Each address must use the format: street address, city, ST ZIP\n" +
    "ZIP is optional. Example: 2249 Washington Ave, Bronx, NY 10456\n" +
    "Example without ZIP: 1101 Forest Ave, Bronx, NY\n\n" +
    "Fix these lines:\n" +
    preview +
    suffix
  );
}

async function geocodeAddresses() {
  if (!validateApiKeys(["googleMapsGeo", "googleMapsJs"])) {
    return;
  }

  const addressText = document.getElementById("addressInput").value;
  const { valid: addresses, invalid } = validateSanitizedAddresses(addressText);

  if (addresses.length === 0) {
    alert("Enter at least one address.");
    return;
  }

  if (invalid.length > 0) {
    alert(formatSanitizedAddressError(invalid));
    return;
  }

  const apiKeys = getApiKeys();
  const mapElement = document.getElementById("map");

  showProgress({
    title: "Plotting addresses",
    message: "Preparing map...",
    estimateSeconds: Math.max(20, addresses.length * 2),
    steps: ["Preparing map...", "Geocoding addresses...", "Adding markers..."],
  });
  setButtonLoading("addressSubmit", true);

  try {
    if (!map) {
      await loadGoogleMapsIfNeeded();
    }

    updateProgressMessage("Geocoding addresses...");

    const response = await fetch("/geocode", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "XMLHttpRequest",
      },
      body: JSON.stringify({
        addresses: addresses,
        google_maps_geo_api_key: apiKeys.googleMapsGeo,
      }),
    });

    if (!response.ok) {
      const errorData = await response.json();
      if (errorData.invalid_addresses?.length) {
        throw new Error(formatSanitizedAddressError(errorData.invalid_addresses));
      }
      throw new Error(errorData.error || "Failed to geocode addresses");
    }

    updateProgressMessage("Adding markers...");
    const data = await response.json();
    const results = data.results;

    markers.forEach((marker) => marker.setMap(null));
    markers = [];

    if (map) {
      map.setCenter({ lat: 40.8448, lng: -73.8648 });
    }

    results.forEach((result, index) => {
      if (result.error) {
        console.error(`Geocoding failed for: ${result.address}`);
        return;
      }

      const marker = new google.maps.Marker({
        position: { lat: result.latitude, lng: result.longitude },
        map: map,
        title: result.address,
      });

      markers.push(marker);

      if (index === 0) {
        map.setCenter({ lat: result.latitude, lng: result.longitude });
      }

      const content = document.createElement("span");
      content.textContent = result.address;
      const infoWindow = new google.maps.InfoWindow({ content });

      marker.addListener("click", () => {
        if (activeInfoWindow) {
          activeInfoWindow.close();
        }
        infoWindow.open(map, marker);
        activeInfoWindow = infoWindow;
      });
    });

    const formattedAddresses = results
      .filter((result) => !result.error && result.address)
      .map((result) => result.address)
      .join("\n");
    if (formattedAddresses) {
      document.getElementById("addressInput").value = formattedAddresses;
    }

    mapElement.style.display = "block";
    document.getElementById("mapEmptyHint").classList.add("hidden");
    document.getElementById("clearMapButton").classList.remove("hidden");

    switchTab("map", { focusPanel: true });

    completeProgress("Addresses plotted on map.");
  } catch (error) {
    console.error("Failed to geocode addresses:", error);
    alert(`Error: ${error.message}`);
  } finally {
    hideProgress();
    setButtonLoading("addressSubmit", false);
  }
}

function countOptimizeStops() {
  const addressText = document.getElementById("optimizeInput").value;
  const { valid: stops } = validateSanitizedAddresses(addressText);
  return stops.length;
}

function syncOptimizeEndFromStart() {
  const endInput = document.getElementById("optimizeEndInput");
  const sameAsStart = document.getElementById("optimizeEndSameAsStart").checked;
  if (sameAsStart) {
    endInput.value = document.getElementById("optimizeStartInput").value;
    endInput.disabled = true;
  } else {
    endInput.disabled = false;
  }
  updateRouteCapacitySummary();
  updateButtonStates();
}

function hasValidOptimizeEndpoints() {
  const startAddress = document.getElementById("optimizeStartInput").value.trim();
  const endAddress = document.getElementById("optimizeEndInput").value.trim();
  return (
    startAddress &&
    endAddress &&
    isSanitizedAddressLine(startAddress) &&
    isSanitizedAddressLine(endAddress)
  );
}

function getSplitMode() {
  const splitModeInput = document.getElementById("splitMode");
  const value = splitModeInput?.value;
  if (value === "balanced_duration" || value === "balanced_distance") {
    return "balanced_duration";
  }
  return "manual";
}

function isBalancedSplitMode(splitMode) {
  return splitMode === "balanced_duration" || splitMode === "balanced_distance";
}

function getNumRoutes() {
  const numRoutesInput = document.getElementById("numRoutes");
  return Math.min(
    50,
    Math.max(1, parseInt(numRoutesInput?.value, 10) || 1)
  );
}

function getRouteCapacities() {
  const inputs = document.querySelectorAll("[data-route-capacity]");
  return Array.from(inputs).map((input) => {
    const value = parseInt(input.value, 10);
    return Number.isFinite(value) && value > 0 ? value : 0;
  });
}

function distributeStopsEvenly(totalStops, numRoutes) {
  if (numRoutes <= 0 || totalStops <= 0) {
    return Array.from({ length: Math.max(numRoutes, 0) }, () => 1);
  }

  const base = Math.floor(totalStops / numRoutes);
  const remainder = totalStops % numRoutes;
  return Array.from({ length: numRoutes }, (_, index) => {
    return base + (index < remainder ? 1 : 0);
  });
}

function renderRouteCapacityInputs() {
  const numRoutesInput = document.getElementById("numRoutes");
  const container = document.getElementById("routeCapacitiesContainer");
  const splitMode = getSplitMode();
  const numRoutes = getNumRoutes();
  numRoutesInput.value = String(numRoutes);

  if (splitMode === "balanced_duration") {
    container.replaceChildren();
    updateRouteCapacitySummary();
    return;
  }

  const existingValues = getRouteCapacities();
  const totalStops = countOptimizeStops();
  const existingSum = existingValues.reduce((sum, value) => sum + value, 0);
  const defaultValues =
    existingValues.length === numRoutes && existingSum === totalStops
      ? existingValues
      : distributeStopsEvenly(totalStops, numRoutes);

  container.replaceChildren();

  for (let routeIndex = 0; routeIndex < numRoutes; routeIndex += 1) {
    const field = document.createElement("div");
    field.className = "field-group";

    const label = document.createElement("label");
    label.setAttribute("for", `routeCapacity${routeIndex + 1}`);
    label.textContent = `Route ${routeIndex + 1} stops`;

    const input = document.createElement("input");
    input.type = "number";
    input.min = "1";
    input.id = `routeCapacity${routeIndex + 1}`;
    input.dataset.routeCapacity = "true";
    input.value = String(defaultValues[routeIndex] || 1);
    input.addEventListener("input", () => {
      updateRouteCapacitySummary();
      updateButtonStates();
    });

    field.appendChild(label);
    field.appendChild(input);
    container.appendChild(field);
  }

  updateRouteCapacitySummary();
}

function updateRouteCapacitySummary() {
  const summary = document.getElementById("routeCapacitySummary");
  const totalStops = countOptimizeStops();
  const routeCapacities = getRouteCapacities();
  const capacitySum = routeCapacities.reduce((sum, value) => sum + value, 0);
  const splitMode = getSplitMode();
  const numRoutes = getNumRoutes();

  summary.classList.remove(
    "route-capacity-summary--match",
    "route-capacity-summary--mismatch"
  );

  if (totalStops === 0) {
    summary.textContent = "No stops listed yet.";
    return;
  }

  if (!hasValidOptimizeEndpoints()) {
    summary.textContent = `${totalStops} stop${totalStops === 1 ? "" : "s"} listed. Add valid start and end addresses.`;
    return;
  }

  if (splitMode === "balanced_duration") {
    if (totalStops < numRoutes) {
      summary.textContent =
        `${totalStops} stop${totalStops === 1 ? "" : "s"} for ${numRoutes} routes — ` +
        "add more stops or reduce the number of routes.";
      summary.classList.add("route-capacity-summary--mismatch");
      return;
    }

    summary.textContent =
      `${totalStops} stops across ${numRoutes} routes — ` +
      "optimizer will split stops to balance total time (drive + 15 min/stop).";
    summary.classList.add("route-capacity-summary--match");
    return;
  }

  if (routeCapacities.length === 0) {
    summary.textContent = `${totalStops} stop${totalStops === 1 ? "" : "s"} to assign.`;
    return;
  }

  if (capacitySum === totalStops) {
    summary.textContent = `${capacitySum} of ${totalStops} stops assigned. Ready to optimize.`;
    summary.classList.add("route-capacity-summary--match");
    return;
  }

  summary.textContent = `${capacitySum} of ${totalStops} stops assigned. Adjust route stops to match.`;
  summary.classList.add("route-capacity-summary--mismatch");
}

function updateButtonStates() {
  const blobInput = document.getElementById("blobInput");
  const addressInput = document.getElementById("addressInput");
  const optimizeInput = document.getElementById("optimizeInput");
  const optimizeStartInput = document.getElementById("optimizeStartInput");
  const optimizeEndInput = document.getElementById("optimizeEndInput");
  const optimizeEndSameAsStart = document.getElementById("optimizeEndSameAsStart");
  const convertButton = document.getElementById("buttonSubmit");
  const plotButton = document.getElementById("addressSubmit");
  const optimizeButton = document.getElementById("optimizeSubmit");
  const clearBlobButton = document.getElementById("clearBlobButton");
  const clearAddressButton = document.getElementById("clearAddressButton");
  const clearOptimizeButton = document.getElementById("clearOptimizeButton");

  const blobHasContent = blobInput.value.trim() !== "";
  convertButton.disabled = !blobHasContent;
  clearBlobButton.disabled = !blobHasContent;

  const addressHasContent = addressInput.value.trim() !== "";
  plotButton.disabled = !addressHasContent;
  clearAddressButton.disabled = !addressHasContent;

  const optimizeHasStops = optimizeInput.value.trim() !== "";
  const totalStops = countOptimizeStops();
  const splitMode = getSplitMode();
  const numRoutes = getNumRoutes();
  const capacitySum = getRouteCapacities().reduce((sum, value) => sum + value, 0);
  const capacitiesMatch = totalStops > 0 && capacitySum === totalStops;
  const balancedReady = totalStops >= numRoutes;
  const optimizeReady =
    splitMode === "balanced_duration" ? balancedReady : capacitiesMatch;
  const endpointsReady = hasValidOptimizeEndpoints();
  optimizeButton.disabled =
    !optimizeHasStops || !endpointsReady || !optimizeReady;
  clearOptimizeButton.disabled =
    !optimizeHasStops &&
    !optimizeStartInput.value.trim() &&
    !optimizeEndInput.value.trim();
}

function clearBlobInput() {
  const input = document.getElementById("blobInput");
  input.value = "";
  document.getElementById("convertOutput").replaceChildren();
  document.getElementById("convertOutputMeta").textContent = "";
  document.getElementById("convertOutputSection").classList.add("hidden");
  const copyBtn = document.getElementById("copyConvertOutput");
  copyBtn.textContent = "Copy";
  copyBtn.classList.remove("btn-copy--success");
  updateButtonStates();
  input.focus();
}

async function copyConvertOutput() {
  const text = document.getElementById("addressInput").value;
  if (!text.trim()) {
    return;
  }

  const copyBtn = document.getElementById("copyConvertOutput");

  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const temp = document.createElement("textarea");
    temp.value = text;
    document.body.appendChild(temp);
    temp.select();
    document.execCommand("copy");
    document.body.removeChild(temp);
  }

  copyBtn.textContent = "Copied!";
  copyBtn.classList.add("btn-copy--success");
  setTimeout(() => {
    copyBtn.textContent = "Copy";
    copyBtn.classList.remove("btn-copy--success");
  }, 2000);
}

function clearOptimizeInput() {
  const startInput = document.getElementById("optimizeStartInput");
  document.getElementById("optimizeInput").value = "";
  startInput.value = "";
  document.getElementById("optimizeEndInput").value = "";
  document.getElementById("optimizeEndSameAsStart").checked = true;
  syncOptimizeEndFromStart();
  document.getElementById("numRoutes").value = "2";
  document.getElementById("splitMode").value = "balanced_duration";
  renderRouteCapacityInputs();
  document.getElementById("optimizeOutput").replaceChildren();
  document.getElementById("optimizeDistance").textContent = "";
  document.getElementById("optimizeDistance").classList.add("hidden");
  document.getElementById("optimizeOutput").classList.add("hidden");
  document.getElementById("flipOptimizeOrderButton").hidden = true;
  document.getElementById("flipOptimizeOrderButton").textContent = "Flip Order";
  lastOptimizeResults = null;
  document.getElementById("resultsEmptyHint").classList.remove("hidden");
  clearOptimizeResultsMap();
  hideResultBanner("optimizeResultBanner");
  clearTabBadge("results");
  savePersistedSettings();
  updateButtonStates();
  startInput.focus();
}

function clearAddressInput() {
  const input = document.getElementById("addressInput");
  input.value = "";
  hideResultBanner("plotResultBanner");
  updateButtonStates();
  input.focus();
}

function clearMap() {
  if (!map) {
    return;
  }

  markers.forEach((marker) => marker.setMap(null));
  markers = [];

  map.setCenter({ lat: 40.8448, lng: -73.8648 });
  map.setZoom(12);

  document.getElementById("map").style.display = "none";
  document.getElementById("mapEmptyHint").classList.remove("hidden");
  document.getElementById("clearMapButton").classList.add("hidden");
  hideResultBanner("plotResultBanner");
  clearTabBadge("map");
  document.getElementById("tab-map").focus();
}

function initPasswordVisibilityToggles() {
  const eyeShowIcon = `
    <svg class="password-toggle__icon password-toggle__icon--show" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"></path>
      <circle cx="12" cy="12" r="3"></circle>
    </svg>`;
  const eyeHideIcon = `
    <svg class="password-toggle__icon password-toggle__icon--hide" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 3l18 18"></path>
      <path d="M10.58 10.58A3 3 0 0 0 12 15a3 3 0 0 0 2.42-4.42"></path>
      <path d="M9.88 4.24A10.94 10.94 0 0 1 12 4c6.5 0 10 7 10 7a18.27 18.27 0 0 1-2.16 3.19"></path>
      <path d="M6.61 6.61A18.48 18.48 0 0 0 2 12s3.5 7 10 7a10.66 10.66 0 0 0 5.39-1.43"></path>
    </svg>`;

  document.querySelectorAll(".field-group input[type='password']").forEach((input) => {
    if (input.closest(".password-field")) {
      return;
    }

    const wrapper = document.createElement("div");
    wrapper.className = "password-field";
    input.parentNode.insertBefore(wrapper, input);
    wrapper.appendChild(input);

    const toggleButton = document.createElement("button");
    toggleButton.type = "button";
    toggleButton.className = "password-toggle";
    toggleButton.setAttribute("aria-label", "Show API key");
    toggleButton.setAttribute("aria-pressed", "false");
    toggleButton.innerHTML = eyeShowIcon + eyeHideIcon;

    toggleButton.addEventListener("click", () => {
      const isVisible = input.type === "text";
      input.type = isVisible ? "password" : "text";
      toggleButton.setAttribute("aria-pressed", String(!isVisible));
      toggleButton.setAttribute(
        "aria-label",
        isVisible ? "Show API key" : "Hide API key"
      );
    });

    wrapper.appendChild(toggleButton);
  });
}

document.addEventListener("DOMContentLoaded", function () {
  const addressInput = document.getElementById("addressInput");
  const blobInput = document.getElementById("blobInput");
  const optimizeInput = document.getElementById("optimizeInput");
  const optimizeStartInput = document.getElementById("optimizeStartInput");
  const optimizeEndInput = document.getElementById("optimizeEndInput");
  const optimizeEndSameAsStart = document.getElementById("optimizeEndSameAsStart");
  const numRoutesInput = document.getElementById("numRoutes");
  const splitModeInput = document.getElementById("splitMode");

  const buttonActions = {
    buttonSubmit: extractAddresses,
    clearBlobButton: clearBlobInput,
    copyConvertOutput,
    addressSubmit: geocodeAddresses,
    clearAddressButton: clearAddressInput,
    clearMapButton: clearMap,
    optimizeSubmit: optimizeRoute,
    clearOptimizeButton: clearOptimizeInput,
    flipOptimizeOrderButton: flipOptimizeRouteOrder,
    expandOptimizeMapButton: toggleOptimizeMapExpanded,
  };
  Object.entries(buttonActions).forEach(([id, action]) => {
    document.getElementById(id).addEventListener("click", action);
  });

  initTabs();
  initSidebar();
  initPasswordVisibilityToggles();
  loadPersistedSettings();
  bindPersistedSettings();
  initOptimizeResultsMapResize();

  const optimizeOutput = document.getElementById("optimizeOutput");
  optimizeOutput?.addEventListener("click", (event) => {
    const deleteButton = event.target.closest("[data-stop-index]");
    if (!deleteButton) {
      return;
    }
    const routeIndex = Number.parseInt(deleteButton.dataset.routeIndex, 10);
    const stopIndex = Number.parseInt(deleteButton.dataset.stopIndex, 10);
    if (Number.isNaN(routeIndex) || Number.isNaN(stopIndex)) {
      return;
    }
    deleteOptimizeStop(routeIndex, stopIndex);
  });

  addressInput.addEventListener("input", updateButtonStates);

  blobInput.addEventListener("input", updateButtonStates);

  optimizeInput.addEventListener("input", () => {
    renderRouteCapacityInputs();
    updateButtonStates();
  });

  optimizeStartInput.addEventListener("input", syncOptimizeEndFromStart);
  optimizeEndInput.addEventListener("input", () => {
    updateRouteCapacitySummary();
    updateButtonStates();
  });
  optimizeEndSameAsStart.addEventListener("change", syncOptimizeEndFromStart);

  numRoutesInput.addEventListener("input", () => {
    renderRouteCapacityInputs();
    updateButtonStates();
  });

  splitModeInput.addEventListener("change", () => {
    renderRouteCapacityInputs();
    updateButtonStates();
  });

  renderRouteCapacityInputs();
  syncOptimizeEndFromStart();

  updateButtonStates();

  window.addEventListener("resize", () => {
    if (activeTab === "map" && map) {
      google.maps.event.trigger(map, "resize");
    }
    if (activeTab === "results" && optimizeResultsMap) {
      google.maps.event.trigger(optimizeResultsMap, "resize");
    }
  });
});
