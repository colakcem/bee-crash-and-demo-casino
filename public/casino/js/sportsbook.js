const API_URL = "http://178.105.34.156:8080/api/casino/sportsbook/events";

let allEvents = [];
let filteredEvents = [];
let betSlip = [];
let activeLeague = "all";

const eventsEl = document.getElementById("sportsEvents");
const leagueListEl = document.getElementById("leagueList");
const betSlipEl = document.getElementById("betSlip");
const liveInfoEl = document.getElementById("liveInfo");
const liveCountEl = document.getElementById("liveCount");
const totalOddsEl = document.getElementById("totalOdds");
const potentialWinEl = document.getElementById("potentialWin");
const stakeInputEl = document.getElementById("stakeInput");
const betMessageEl = document.getElementById("betMessage");

function safeText(value) {
  return String(value ?? "").replace(/[<>&"]/g, function (char) {
    return {
      "<": "&lt;",
      ">": "&gt;",
      "&": "&amp;",
      '"': "&quot;",
    }[char];
  });
}

function formatDate(value) {
  if (!value) return "-";
  return new Date(value).toLocaleString("tr-TR");
}

function normalizeEvents(rawEvents) {
  return rawEvents
    .map(function (event) {
      const market = event.markets && event.markets[0];

      if (!market || !Array.isArray(market.selections)) {
        return null;
      }

      return {
        eventId: event.eventId,
        sport: event.sport || "Sports",
        league: event.league || "Live Odds",
        homeTeam: event.homeTeam || "Home",
        awayTeam: event.awayTeam || "Away",
        startsAt: event.startsAt,
        marketId: market.marketId,
        marketName: market.name || "Match Winner",
        selections: market.selections,
      };
    })
    .filter(Boolean);
}

async function loadEvents() {
  if (eventsEl) {
    eventsEl.innerHTML = '<div class="loading">Oranlar yükleniyor...</div>';
  }

  try {
    const response = await fetch(API_URL);
    const result = await response.json();

    if (!result.ok) {
      throw new Error(result.message || "Odds verisi alınamadı.");
    }

    allEvents = normalizeEvents(result.data && result.data.events ? result.data.events : []);
    filteredEvents = allEvents.slice();

    renderLeagues();
    applyFilters();
  } catch (error) {
    console.error("sportsbook_load_failed", error);

    if (eventsEl) {
      eventsEl.innerHTML = '<div class="error-box">Oranlar yüklenemedi.</div>';
    }
  }
}

function renderLeagues() {
  if (!leagueListEl) return;

  const counts = {};

  allEvents.forEach(function (event) {
    const key = event.league || event.sport || "Other";
    counts[key] = (counts[key] || 0) + 1;
  });

  const leagues = Object.keys(counts).sort();

  const items = [
    '<div class="league-item ' + (activeLeague === "all" ? "active" : "") + '" data-league="all"><span>Tüm Sporlar</span><small>' + allEvents.length + '</small></div>',
  ];

  leagues.forEach(function (league) {
    items.push(
      '<div class="league-item ' +
        (activeLeague === league ? "active" : "") +
        '" data-league="' +
        safeText(league) +
        '"><span>' +
        safeText(league) +
        "</span><small>" +
        counts[league] +
        "</small></div>"
    );
  });

  leagueListEl.innerHTML = items.join("");

  leagueListEl.querySelectorAll(".league-item").forEach(function (item) {
    item.addEventListener("click", function () {
      activeLeague = item.getAttribute("data-league") || "all";
      renderLeagues();
      applyFilters();
    });
  });
}

function applyFilters() {
  const searchInput = document.getElementById("sportsSearch");
  const query = searchInput ? searchInput.value.trim().toLowerCase() : "";

  filteredEvents = allEvents.filter(function (event) {
    const leagueOk = activeLeague === "all" || event.league === activeLeague;

    const searchText = [
      event.sport,
      event.league,
      event.homeTeam,
      event.awayTeam,
      event.marketName,
    ]
      .join(" ")
      .toLowerCase();

    const searchOk = !query || searchText.includes(query);

    return leagueOk && searchOk;
  });

  renderEvents();
}

function renderEvents() {
  if (!eventsEl) return;

  if (liveCountEl) {
    liveCountEl.textContent = String(filteredEvents.length);
  }

  if (!filteredEvents.length) {
    eventsEl.innerHTML = '<div class="empty-events">Gösterilecek maç bulunamadı.</div>';
    return;
  }

  eventsEl.innerHTML = filteredEvents
    .map(function (event) {
      const oddsHtml = event.selections
        .map(function (selection) {
          const bet = {
            eventId: event.eventId,
            sport: event.sport,
            league: event.league,
            homeTeam: event.homeTeam,
            awayTeam: event.awayTeam,
            startsAt: event.startsAt,
            marketId: event.marketId,
            marketName: event.marketName,
            selectionId: selection.selectionId,
            selectionLabel: selection.label,
            odds: Number(selection.odds),
          };

          const isSelected = betSlip.some(function (item) {
            return item.eventId === bet.eventId && item.selectionId === bet.selectionId;
          });

          return (
            '<button class="odd-btn ' +
            (isSelected ? "selected" : "") +
            '" data-bet=\'' +
            safeText(JSON.stringify(bet)) +
            "'>" +
            "<span>" +
            safeText(selection.label) +
            "</span><strong>" +
            safeText(selection.odds) +
            "</strong></button>"
          );
        })
        .join("");

      return (
        '<div class="event-row" data-event-id="' +
        safeText(event.eventId) +
        '">' +
        '<div class="event-meta">' +
        '<div class="league-name">' +
        safeText(event.sport) +
        " • " +
        safeText(event.league) +
        "</div>" +
        '<div class="teams">' +
        safeText(event.homeTeam) +
        " - " +
        safeText(event.awayTeam) +
        "</div>" +
        '<div class="time">' +
        formatDate(event.startsAt) +
        "</div>" +
        "</div>" +
        '<div class="odds-grid">' +
        oddsHtml +
        "</div>" +
        "</div>"
      );
    })
    .join("");

  eventsEl.querySelectorAll(".odd-btn").forEach(function (button) {
    button.addEventListener("click", function (event) {
      event.stopPropagation();

      const raw = button.getAttribute("data-bet");
      if (!raw) return;

      addBet(JSON.parse(raw));
    });
  });

  eventsEl.querySelectorAll(".event-row").forEach(function (row) {
    row.addEventListener("click", function () {
      const eventId = row.getAttribute("data-event-id");
      const selectedEvent = allEvents.find(function (event) {
        return event.eventId === eventId;
      });

      if (selectedEvent) {
        renderLiveInfo(selectedEvent);
      }
    });
  });
}

function renderLiveInfo(event) {
  if (!liveInfoEl) return;

  liveInfoEl.innerHTML =
    "<strong>" +
    safeText(event.homeTeam) +
    " - " +
    safeText(event.awayTeam) +
    "</strong>" +
    "<span>" +
    safeText(event.sport) +
    " • " +
    safeText(event.league) +
    "</span>" +
    "<span>Başlangıç: " +
    formatDate(event.startsAt) +
    "</span>";
}

function addBet(bet) {
  const sameEventIndex = betSlip.findIndex(function (item) {
    return item.eventId === bet.eventId;
  });

  if (sameEventIndex >= 0) {
    betSlip[sameEventIndex] = bet;
  } else {
    betSlip.push(bet);
  }

  renderBetSlip();
  renderEvents();
}

function removeBet(index) {
  betSlip.splice(index, 1);
  renderBetSlip();
  renderEvents();
}

function clearSlip() {
  betSlip = [];
  renderBetSlip();
  renderEvents();
}

function getTotalOdds() {
  if (!betSlip.length) return 0;

  return betSlip.reduce(function (total, bet) {
    return total * Number(bet.odds || 1);
  }, 1);
}

function renderBetSlip() {
  if (!betSlipEl) return;

  if (!betSlip.length) {
    betSlipEl.innerHTML =
      '<div class="empty-slip"><b>Bahis kuponu boş.</b><span>Bahis yapabilmek için etkinlik seçiniz.</span></div>';
  } else {
    betSlipEl.innerHTML = betSlip
      .map(function (bet, index) {
        return (
          '<div class="bet-item">' +
          '<div class="bet-top">' +
          '<div class="bet-teams">' +
          safeText(bet.homeTeam) +
          " - " +
          safeText(bet.awayTeam) +
          "</div>" +
          '<button class="remove-btn" data-remove-index="' +
          index +
          '">✕</button>' +
          "</div>" +
          '<div class="bet-selection">' +
          safeText(bet.marketName) +
          " • <b>" +
          safeText(bet.selectionLabel) +
          "</b></div>" +
          '<div class="bet-selection">Oran: <b>' +
          safeText(bet.odds) +
          "</b></div>" +
          "</div>"
        );
      })
      .join("");

    betSlipEl.querySelectorAll(".remove-btn").forEach(function (button) {
      button.addEventListener("click", function () {
        removeBet(Number(button.getAttribute("data-remove-index")));
      });
    });
  }

  updateSlipSummary();
}

function updateSlipSummary() {
  const stake = Number(stakeInputEl ? stakeInputEl.value : 0) || 0;
  const totalOdds = getTotalOdds();
  const potentialWin = stake * totalOdds;

  if (totalOddsEl) {
    totalOddsEl.textContent = totalOdds ? totalOdds.toFixed(2) : "0.00";
  }

  if (potentialWinEl) {
    potentialWinEl.textContent = potentialWin.toFixed(2) + " EUR";
  }
}

function placeBet() {
  if (!betMessageEl) return;

  if (!betSlip.length) {
    betMessageEl.className = "bet-message";
    betMessageEl.textContent = "Önce kupona seçim ekle.";
    return;
  }

  const stake = Number(stakeInputEl ? stakeInputEl.value : 0);

  if (!stake || stake <= 0) {
    betMessageEl.className = "bet-message";
    betMessageEl.textContent = "Geçerli bahis tutarı gir.";
    return;
  }

  betMessageEl.className = "bet-message ok";
  betMessageEl.textContent =
    "Kupon hazır. Bir sonraki aşamada backend bet endpointine bağlayacağız.";
}

document.addEventListener("DOMContentLoaded", function () {
  const searchInput = document.getElementById("sportsSearch");
  const refreshBtn = document.getElementById("refreshOddsBtn");
  const clearSlipBtn = document.getElementById("clearSlipBtn");
  const placeBetBtn = document.getElementById("placeBetBtn");

  if (searchInput) {
    searchInput.addEventListener("input", applyFilters);
  }

  if (refreshBtn) {
    refreshBtn.addEventListener("click", loadEvents);
  }

  if (clearSlipBtn) {
    clearSlipBtn.addEventListener("click", clearSlip);
  }

  if (placeBetBtn) {
    placeBetBtn.addEventListener("click", placeBet);
  }

  if (stakeInputEl) {
    stakeInputEl.addEventListener("input", updateSlipSummary);
  }

  document.querySelectorAll(".quick-stakes button").forEach(function (button) {
    button.addEventListener("click", function () {
      if (!stakeInputEl) return;
      stakeInputEl.value = button.getAttribute("data-stake") || "100";
      updateSlipSummary();
    });
  });

  renderBetSlip();
  loadEvents();

  setInterval(loadEvents, 30000);
});