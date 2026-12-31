let chartMatches = [];
let activeView = "song";
let activeChartMode = "daily_top_100";
const CHART_LABELS = {
  daily_top_100: "Daily Top 100",
  real_time_top_200: "Real-time Top 200",
};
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

function makeArtwork(song, sizeClass = "artwork") {
  const image = document.createElement("img");
  image.className = sizeClass;
  image.alt = "";
  image.loading = "lazy";
  const artworkUrl = safeImageUrl(song?.artwork_url);
  if (artworkUrl) image.src = artworkUrl;
  return image;
}

function makeSongLink(song, className) {
  const title = document.createElement(song?.link && /^https:\/\//.test(song.link) ? "a" : "span");
  title.className = className;
  title.textContent = song?.name || "Unknown song";
  if (title.tagName === "A") {
    title.href = song.link;
    title.target = "_blank";
    title.rel = "noreferrer";
  }
  return title;
}

function makeRow(song, rank, showArtwork = false) {
  const row = document.createElement("div");
  row.className = "group-row";
  const rankCell = document.createElement("span");
  rankCell.className = "rank";
  rankCell.textContent = rank ? `#${rank}` : "—";
  const songCell = document.createElement("div");
  songCell.className = "row-song";
  if (showArtwork) songCell.append(makeArtwork(song));
  const copy = document.createElement("div");
  copy.className = "row-copy";
  copy.append(makeSongLink(song, "row-title"));
  const artist = document.createElement("span");
  artist.className = "row-artist";
  artist.textContent = song?.artist_name || "Unknown artist";
  copy.append(artist);
  songCell.append(copy);
  row.append(rankCell, songCell);
  return row;
}

function groupBySong(matches) {
  const songs = new Map();
  for (const match of matches) {
    const song = match.song || {};
    const key = song.id || `${song.name || ""}\u0000${song.artist_name || ""}`.toLocaleLowerCase();
    if (!songs.has(key)) songs.set(key, { song, regions: [] });
    songs.get(key).regions.push(match);
  }
  return [...songs.values()].sort((left, right) =>
    (left.song.name || "").localeCompare(right.song.name || "", undefined, { sensitivity: "base" }));
}

function groupByRegion(matches) {
  const regions = new Map();
  for (const match of matches) {
    const key = `${match.country_code || ""}\u0000${match.region || ""}`;
    if (!regions.has(key)) regions.set(key, { name: match.region || "Unknown region", code: match.country_code, songs: [] });
    regions.get(key).songs.push(match);
  }
  return [...regions.values()].sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: "base" }));
}

function makeGroupCard(titleText, subtitleText, countText, rows, song = null) {
  const card = document.createElement("article");
  card.className = "group-card";
  const header = document.createElement("header");
  header.className = "group-head";
  const identity = document.createElement("div");
  identity.className = "group-identity";
  if (song) identity.append(makeArtwork(song));
  const copy = document.createElement("div");
  copy.className = "group-copy";
  const title = song ? makeSongLink(song, "group-title") : document.createElement("strong");
  if (!song) {
    title.className = "group-title";
    title.textContent = titleText;
  }
  copy.append(title);
  if (subtitleText) {
    const subtitle = document.createElement("span");
    subtitle.className = "group-subtitle";
    subtitle.textContent = subtitleText;
    copy.append(subtitle);
  }
  identity.append(copy);
  const count = document.createElement("span");
  count.className = "count-badge";
  count.textContent = countText;
  header.append(identity, count);
  const labels = document.createElement("div");
  labels.className = "group-labels";
  labels.setAttribute("aria-hidden", "true");
  labels.append(document.createTextNode("Rank"));
  const middleLabel = document.createElement("span");
  middleLabel.textContent = activeView === "song" ? "Region" : "Song";
  labels.append(middleLabel);
  card.append(header, labels, ...rows);
  return card;
}

function renderSongView(list) {
  for (const group of groupBySong(chartMatches)) {
    const regions = group.regions.sort((a, b) => (a.rank || 999) - (b.rank || 999));
    const rows = regions.map((match) => {
      const row = document.createElement("div");
      row.className = "group-row";
      const rank = document.createElement("span");
      rank.className = "rank";
      rank.textContent = match.rank ? `#${match.rank}` : "—";
      const region = document.createElement("span");
      region.className = "region";
      region.textContent = match.country_code === "global" ? "Global" : `${match.country_code || ""} · ${match.region || "Unknown region"}`;
      row.append(rank, region);
      return row;
    });
    list.append(makeGroupCard(group.song.name || "Unknown song", group.song.artist_name || "Unknown artist", `${regions.length} ${regions.length === 1 ? "region" : "regions"}`, rows, group.song));
  }
}

function renderRegionView(list) {
  for (const group of groupByRegion(chartMatches)) {
    const songs = group.songs.sort((a, b) => (a.rank || 999) - (b.rank || 999));
    const rows = songs.map((match) => makeRow(match.song, match.rank, true));
    list.append(makeGroupCard(group.name, group.code === "global" ? "GLOBAL CHART" : activeChartMode === "real_time_top_200" ? "REAL-TIME TOP 200" : "DAILY TOP 100", `${songs.length} ${songs.length === 1 ? "song" : "songs"}`, rows));
  }
}

function renderMatches() {
  const list = $("#matchList");
  list.replaceChildren();
  if (!chartMatches.length) {
    const empty = document.createElement("p");
    empty.className = "status";
    empty.textContent = "No shared tracked songs or artists appeared in the scanned regional charts.";
    list.append(empty);
    return;
  }
  if (activeView === "song") renderSongView(list);
  else renderRegionView(list);
}

async function fetchScanBatch(offset, chartMode) {
  const params = new URLSearchParams({ offset: String(offset), limit: String(BATCH_SIZE), chart_mode: chartMode });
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
  activeChartMode = document.querySelector('input[name="chartMode"]:checked').value;
  button.disabled = true;
  $("#chartChoice").disabled = true;
  $("#results").hidden = true;
  chartMatches = [];
  showLoading(`Starting a ${CHART_LABELS[activeChartMode]} scan…`);
  try {
    let offset = 0;
    let totalRegions = 0;
    let scannedRegions = 0;
    let unavailableRegions = 0;
    let scannedAt = new Date().toISOString();
    do {
      const body = await fetchScanBatch(offset, activeChartMode);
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
    $("#summaryTitle").textContent = `${chartMatches.length} ${CHART_LABELS[activeChartMode]} ${chartMatches.length === 1 ? "match" : "matches"}`;
    $("#summaryDetail").textContent = `${scannedRegions} of ${totalRegions} regions scanned${unavailableRegions ? ` · ${unavailableRegions} unavailable` : ""}`;
    $("#scanTime").textContent = `Scanned ${new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(scannedAt))}`;
    $("#results").hidden = false;
    renderMatches();
    setStatus("Regional chart scan complete.");
  } catch (error) {
    setStatus(error.message || "The regional chart scan failed. Please try again.", "error");
  } finally {
    button.disabled = false;
    $("#chartChoice").disabled = false;
  }
}

function updateChartInfo() {
  const chartMode = document.querySelector('input[name="chartMode"]:checked').value;
  $("#scanInfo").textContent = chartMode === "real_time_top_200"
    ? "Up to 200 songs per storefront · No global chart · Apple sets refresh timing"
    : "100 songs per region · Charts refresh on Apple Music's schedule";
}

document.querySelectorAll('input[name="chartMode"]').forEach((input) => {
  input.addEventListener("change", updateChartInfo);
});
$("#scanButton").addEventListener("click", runScan);
document.querySelectorAll(".filter-button").forEach((button) => {
  button.addEventListener("click", () => {
    activeView = button.dataset.view;
    document.querySelectorAll(".filter-button").forEach((filterButton) => {
      filterButton.setAttribute("aria-pressed", String(filterButton === button));
    });
    renderMatches();
  });
});
