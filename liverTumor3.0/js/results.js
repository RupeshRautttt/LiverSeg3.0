/* Results page: cards, charts and tables, all from window.PROJECT. */
(function () {
  "use strict";

  if (!window.PROJECT) return;
  var P = window.PROJECT;
  var pp = P.metrics.postprocessed;
  var rawM = P.metrics.raw;
  var cases = P.metrics.perCase;
  var fmt = function (v, d) { return v == null ? "—" : Number(v).toFixed(d == null ? 3 : d); };

  /* ---------- summary cards ---------- */
  var cards = [
    { key: "liver", label: "Liver", color: "#10B981", cls: "liver" },
    { key: "tumor", label: "Tumor", color: "#F59E0B", cls: "tumor" },
    { key: "whole_liver", label: "Whole liver", color: "#0284C7", cls: "whole" },
  ];
  var host = document.getElementById("summary-cards");
  if (host) {
    cards.forEach(function (c) {
      var m = pp[c.key];
      var el = document.createElement("div");
      el.className = "metric-card reveal";
      el.innerHTML =
        '<header><i class="swatch" style="background:' + c.color + '"></i> ' + c.label + '</header>' +
        '<div class="metric-value">' + fmt(m.dice_mean) + '<small>Dice</small></div>' +
        '<p class="metric-sub">SD ' + fmt(m.dice_std) + ' · median ' + fmt(m.dice_median) + ' · IoU ' + fmt(m.iou_mean) + '</p>' +
        '<div class="bar bar--' + c.cls + '"><i data-width="' + (m.dice_mean * 100).toFixed(1) + '%"></i></div>';
      host.appendChild(el);
    });
    var bio = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (!e.isIntersecting) return;
        e.target.classList.add("is-in");
        var bar = e.target.querySelector(".bar i");
        bar.style.width = bar.getAttribute("data-width");
        bio.unobserve(e.target);
      });
    }, { threshold: 0.25 });
    Array.prototype.forEach.call(host.children, function (el) { bio.observe(el); });
  }

  /* ---------- tables ---------- */
  var tableBody = document.getElementById("case-table");
  if (tableBody) {
    cases.forEach(function (c) {
      var tr = document.createElement("tr");
      tr.innerHTML =
        "<td>Case " + c.id + "</td>" +
        '<td class="num">' + fmt(c.liver) + "</td>" +
        '<td class="num">' + fmt(c.tumor) + "</td>" +
        '<td class="num">' + fmt(c.wholeLiver) + "</td>" +
        '<td class="num">' + fmt(c.tumorRaw) + "</td>";
      tableBody.appendChild(tr);
    });
  }

  var summaryTable = document.getElementById("summary-table");
  if (summaryTable) {
    cards.forEach(function (c) {
      var a = pp[c.key];
      var b = rawM[c.key];
      var tr = document.createElement("tr");
      tr.innerHTML =
        '<td><i class="swatch" style="background:' + c.color + '"></i> ' + c.label + "</td>" +
        '<td class="num">' + fmt(a.dice_mean) + "</td>" +
        '<td class="num">' + fmt(a.dice_std) + "</td>" +
        '<td class="num">' + fmt(a.dice_median) + "</td>" +
        '<td class="num">' + fmt(a.iou_mean) + "</td>" +
        '<td class="num">' + fmt(b.dice_mean) + "</td>";
      summaryTable.appendChild(tr);
    });
  }

  /* ---------- charts ---------- */
  var drawn = {};

  function whenVisible(id, draw) {
    var node = document.getElementById(id);
    if (!node) return;
    if (!("IntersectionObserver" in window)) return draw();
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (!e.isIntersecting) return;
        io.disconnect();
        draw();
      });
    }, { threshold: 0.2 });
    io.observe(node);
  }

  function drawLoss() {
    var node = document.getElementById("loss-chart");
    if (!node) return;
    var svg = Charts.lineChart(node, {
      x: P.history.epochs,
      series: [
        { name: "train", color: "#0284C7", values: P.history.loss },
        { name: "val", color: "#E11D48", values: P.history.valLoss },
      ],
      height: 270,
      clampZero: true,
      area: true,
      ariaLabel: "Training and validation loss over 150 epochs",
    });
    requestAnimationFrame(function () { svg.classList.add("is-in"); });
  }

  function drawDice() {
    var node = document.getElementById("dice-chart");
    if (!node) return;
    var svg = Charts.lineChart(node, {
      x: P.history.epochs,
      series: [
        { name: "liver", color: "#059669", values: P.history.liver },
        { name: "tumor", color: "#D97706", values: P.history.tumor },
        { name: "val liver", color: "#0284C7", values: P.history.valLiver },
        { name: "val tumor", color: "#E11D48", values: P.history.valTumor },
      ],
      height: 270,
      yMin: 0,
      yMax: 1,
      ariaLabel: "Dice score over 150 epochs for liver and tumor",
    });
    requestAnimationFrame(function () { svg.classList.add("is-in"); });
  }

  var activeClass = "liver";
  var titles = {
    liver: ["Liver Dice per patient", "Mean 0.959 · median 0.959"],
    tumor: ["Tumor Dice per patient", "Mean 0.537 · median 0.703"],
    wholeLiver: ["Whole-liver Dice per patient", "Mean 0.964 · median 0.971"],
  };

  function drawBars() {
    var node = document.getElementById("case-chart");
    if (!node) return;
    var key = activeClass;
    var color = key === "liver" ? "#059669" : key === "tumor" ? "#F59E0B" : "#0284C7";
    var values = cases.map(function (c) { return c[key]; });
    Charts.barChart(node, {
      labels: cases.map(function (c) { return String(c.id); }),
      values: values,
      color: color,
      height: 290,
      ariaLabel: titles[key][0],
    });
    var t = titles[key];
    document.getElementById("bar-title").textContent = t[0];
    document.getElementById("bar-sub").textContent = t[1] + " · dashed line = 1.0";
  }

  whenVisible("loss-chart", function () { drawLoss(); drawn.loss = true; });
  whenVisible("dice-chart", function () { drawDice(); drawn.dice = true; });
  whenVisible("case-chart", function () { drawBars(); drawn.bars = true; });

  var tabs = document.querySelectorAll(".tab[data-class]");
  Array.prototype.forEach.call(tabs, function (tab) {
    tab.addEventListener("click", function () {
      Array.prototype.forEach.call(tabs, function (t) { t.setAttribute("aria-selected", "false"); });
      tab.setAttribute("aria-selected", "true");
      activeClass = tab.getAttribute("data-class");
      drawBars();
    });
  });

  /* redraw on resize (debounced) */
  var timer = null;
  var lastWidth = window.innerWidth;
  window.addEventListener("resize", function () {
    if (Math.abs(window.innerWidth - lastWidth) < 40) return;
    lastWidth = window.innerWidth;
    clearTimeout(timer);
    timer = setTimeout(function () {
      if (drawn.loss) drawLoss();
      if (drawn.dice) drawDice();
      if (drawn.bars) drawBars();
    }, 220);
  });

  var year = document.getElementById("year");
  if (year) year.textContent = new Date().getFullYear();
})();
