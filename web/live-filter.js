let chartMatches = [];
let activeFilter = "all";
const BATCH_SIZE = 10;
const $ = (selector) => document.querySelector(selector);

function setStatus(message, kind = "") {
  const status = $("#scanStatus");
  status.dataset.kind = kind;
  status.replaceChildren(document.createTextNode(message));
}

function showLoading(message) {
  const status = $("#scanStatus");
  status.dataset.kind = "";
  status.replaceChildren();
  const spinner = document.createElement("span");
  spinner.className = "spinner";
  spinner.setAttribute("aria-hidden", "true");
  status.append(spinner, document.createTextNode(message));
}

function safeImageUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : "";
  } catch {
    return "";
  }
}

function matchKind(match, trackedItem) {
  return trackedItem.kind === "artist" ? "artist" : "song";
}

function makeMatchCard(match) {
  const card = document.createElement("article");
  card.className = "match-card";
  const image = document.createElement("img");
  image.className = "artwork";
  image.alt = "";
  image.loading = "lazy";
  const artworkUrl = safeImageUrl(match.song?.artwork_url);
  if (artworkUrl) image.src = artworkUrl;
  const copy = document.createElement("div");
  copy.className = "match-copy";
  const title = document.createElement(match.song?.link ? "a" : "span");
  title.className = "song-title";
  title.textContent = match.song?.name || "Unknown song";
  if (match.song?.link && /^https:\/\//.test(match.song.link)) {
    title.href = match.song.link;
    title.target = "_blank";
    title.rel = "noreferrer";
  }
  const artist = document.createElement("span");
  artist.className = "song-artist";
  artist.textContent = match.song?.artist_name || "Unknown artist";
  const trackedNames = [...new Set((match.matched_items || []).map((item) => `${item.kind}: ${item.name}`))];
  const tracked = document.createElement("span");
  tracked.className = "tracked-as";
  tracked.textContent = `Matched the shared ${trackedNames.join(" · ")}`;
  copy.append(title, artist, tracked);
  const region = document.createElement("div");
  region.className = "region-badge";
  const rank = document.createElement("span");
  rank.className = "rank";
  rank.textContent = match.rank ? `#${match.rank}` : "Charted";
  const regionName = document.createElement("span");
  regionName.className = "region";
  regionName.textContent = match.country_code === "global" ? "GLOBAL" : `${match.country_code} · ${match.region}`;
  region.append(rank, regionName);
  card.append(image, copy, region);
  card.dataset.kinds = [...new Set((match.matched_items || []).map((item) => matchKind(match, item)))].join(" ");
  return card;
}

function renderMatches() {
  const list = $("#matchList");
  list.replaceChildren();
  const visible = chartMatches.filter((match) => activeFilter === "all" ||
    (match.matched_items || []).some((item) => matchKind(match, item) === activeFilter));
  if (!visible.length) {
    const empty = document.createElement("p");
    empty.className = "status";
    empty.textContent = chartMatches.length
      ? "No matches in this filter. Try All matches."
      : "No shared tracked songs or artists appeared in the scanned regional charts.";
    list.append(empty);
    return;
  }
  visible.forEach((match) => list.append(makeMatchCard(match)));
}

async function fetchScanBatch(offset) {
  const params = new URLSearchParams({ offset: String(offset), limit: String(BATCH_SIZE) });
  const response = await fetch(`/tracker/public/live-filter?${params}`, {
    headers: { Accept: "application/json" },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error || `Chart batch failed with HTTP ${response.status}.`);
  }
  return body;
}

async function runScan() {
  const button = $("#scanButton");
  button.disabled = true;
  $("#results").hidden = true;
  chartMatches = [];
  showLoading("Starting a public chart scan…");
  try {
    let offset = 0;
    let totalRegions = 0;
    let scannedRegions = 0;
    let unavailableRegions = 0;
    let scannedAt = new Date().toISOString();
    do {
      const body = await fetchScanBatch(offset);
      totalRegions = body.total_regions || 0;
      scannedRegions += body.scanned_regions || 0;
      unavailableRegions += (body.failed_regions || []).length;
      chartMatches.push(...(body.matches || []));
      offset = body.next_offset || 0;
      scannedAt = body.scanned_at || scannedAt;
      showLoading(`Scanned ${scannedRegions} of ${totalRegions} regions…`);
      if (!body.has_more) break;
    } while (true);

    chartMatches.sort((left, right) => left.region.localeCompare(right.region) || (left.rank || 999) - (right.rank || 999));
    activeFilter = "all";
    document.querySelectorAll(".filter-button").forEach((filterButton) => {
      filterButton.setAttribute("aria-pressed", String(filterButton.dataset.filter === activeFilter));
    });
    $("#summaryTitle").textContent = `${chartMatches.length} chart ${chartMatches.length === 1 ? "match" : "matches"}`;
    $("#summaryDetail").textContent = `${scannedRegions} of ${totalRegions} regions scanned${unavailableRegions ? ` · ${unavailableRegions} unavailable` : ""}`;
    $("#scanTime").textContent = `Scanned ${new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(scannedAt))}`;
    $("#results").hidden = false;
    renderMatches();
    setStatus("Regional chart scan complete.");
  } catch (error) {
    setStatus(error.message || "The regional chart scan failed. Please try again.", "error");
  } finally {
    button.disabled = false;
  }
}

$("#scanButton").addEventListener("click", runScan);
document.querySelectorAll(".filter-button").forEach((button) => {
  button.addEventListener("click", () => {
    activeFilter = button.dataset.filter;
    document.querySelectorAll(".filter-button").forEach((filterButton) => {
      filterButton.setAttribute("aria-pressed", String(filterButton === button));
    });
    renderMatches();
  });
});
