/* Small SVG chart helpers. No dependencies. */
(function () {
  "use strict";

  var NS = "http://www.w3.org/2000/svg";

  function el(name, attrs) {
    var node = document.createElementNS(NS, name);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        node.setAttribute(k, attrs[k]);
      });
    }
    return node;
  }

  function niceTicks(min, max, count) {
    var span = max - min;
    if (span <= 0) span = 1;
    var step = Math.pow(10, Math.floor(Math.log10(span / count)));
    var err = (span / count) / step;
    if (err >= 7.5) step *= 10;
    else if (err >= 3.5) step *= 5;
    else if (err >= 1.5) step *= 2;
    var first = Math.ceil(min / step) * step;
    var ticks = [];
    for (var v = first; v <= max + step * 0.001; v += step) {
      ticks.push(Math.round(v * 1e6) / 1e6);
    }
    return ticks;
  }

  function fmt(v) {
    if (Math.abs(v) >= 100) return String(Math.round(v));
    if (Math.abs(v) >= 10) return v.toFixed(1);
    return v.toFixed(1);
  }

  var uid = 0;

  /**
   * Draw a multi-series line chart.
   * opts: { series: [{name, color, values}], x: [..], yMin, yMax, xLabel, yLabel,
   *         height, area (bool) }
   */
  function lineChart(host, opts) {
    host.innerHTML = "";
    var series = opts.series;
    var x = opts.x;
    var height = opts.height || 260;
    var width = Math.max(320, host.clientWidth || 640);
    var pad = { top: 18, right: 16, bottom: 34, left: 44 };

    var values = [];
    series.forEach(function (s) {
      s.values.forEach(function (v) {
        if (typeof v === "number" && isFinite(v)) values.push(v);
      });
    });
    var yMin = opts.yMin != null ? opts.yMin : Math.min.apply(null, values);
    var yMax = opts.yMax != null ? opts.yMax : Math.max.apply(null, values);
    var padY = (yMax - yMin) * 0.08 || 0.05;
    if (opts.yMin == null) yMin -= padY;
    if (opts.yMax == null) yMax += padY;
    if (opts.clampZero && yMin < 0) yMin = 0;

    var iw = width - pad.left - pad.right;
    var ih = height - pad.top - pad.bottom;
    function px(i) {
      return pad.left + (iw * i) / Math.max(1, x.length - 1);
    }
    function py(v) {
      return pad.top + ih - ((v - yMin) / (yMax - yMin)) * ih;
    }

    var svg = el("svg", {
      viewBox: "0 0 " + width + " " + height,
      preserveAspectRatio: "none",
      role: "img",
      "aria-label": opts.ariaLabel || "line chart",
    });
    svg.setAttribute("class", "chart");

    var ticks = niceTicks(yMin, yMax, 5);
    ticks.forEach(function (t) {
      var y = py(t);
      svg.appendChild(
        el("line", {
          x1: pad.left,
          x2: width - pad.right,
          y1: y,
          y2: y,
          class: "chart-grid",
        })
      );
      var label = el("text", {
        x: pad.left - 10,
        y: y + 4,
        class: "chart-tick",
        "text-anchor": "end",
      });
      label.textContent = fmt(t);
      svg.appendChild(label);
    });

    var xTicks = niceTicks(x[0], x[x.length - 1], width < 520 ? 3 : 6);
    xTicks.forEach(function (t) {
      if (t < x[0] || t > x[x.length - 1]) return;
      var ratio = (t - x[0]) / Math.max(1, x[x.length - 1] - x[0]);
      var xx = pad.left + iw * ratio;
      var label = el("text", {
        x: xx,
        y: height - 12,
        class: "chart-tick",
        "text-anchor": "middle",
      });
      label.textContent = String(Math.round(t));
      svg.appendChild(label);
    });

    var defs = el("defs");
    svg.appendChild(defs);

    series.forEach(function (s, si) {
      var d = "";
      var started = false;
      s.values.forEach(function (v, i) {
        if (typeof v !== "number" || !isFinite(v)) {
          started = false;
          return;
        }
        d += (started ? "L" : "M") + px(i).toFixed(1) + " " + py(v).toFixed(1) + " ";
        started = true;
      });
      if (!d) return;

      if (opts.area && si === 0) {
        var id = "grad" + ++uid;
        var grad = el("linearGradient", { id: id, x1: "0", y1: "0", x2: "0", y2: "1" });
        grad.appendChild(el("stop", { offset: "0%", "stop-color": s.color, "stop-opacity": "0.28" }));
        grad.appendChild(el("stop", { offset: "100%", "stop-color": s.color, "stop-opacity": "0" }));
        defs.appendChild(grad);
        var first = s.values.findIndex(function (v) {
          return typeof v === "number";
        });
        var last = s.values.length - 1;
        while (last >= 0 && typeof s.values[last] !== "number") last--;
        var areaD =
          d + "L" + px(last).toFixed(1) + " " + py(yMin) + " L" + px(first).toFixed(1) + " " + py(yMin) + " Z";
        svg.appendChild(el("path", { d: areaD, fill: "url(#" + id + ")", stroke: "none" }));
      }

      var path = el("path", {
        d: d,
        fill: "none",
        stroke: s.color,
        "stroke-width": 2,
        "stroke-linejoin": "round",
        "stroke-linecap": "round",
        class: "chart-line",
        "stroke-dasharray": "1",
        pathLength: "1",
      });
      svg.appendChild(path);
    });

    host.appendChild(svg);
    return svg;
  }

  /** Vertical bars. opts: { labels, values, color, height, ariaLabel } */
  function barChart(host, opts) {
    host.innerHTML = "";
    var vals = opts.values;
    var n = vals.length;
    var height = opts.height || 260;
    var width = Math.max(320, host.clientWidth || 640);
    var pad = { top: 14, right: 10, bottom: 40, left: 44 };
    var iw = width - pad.left - pad.right;
    var ih = height - pad.top - pad.bottom;
    var max = 1;

    var svg = el("svg", {
      viewBox: "0 0 " + width + " " + height,
      preserveAspectRatio: "none",
      role: "img",
      "aria-label": opts.ariaLabel || "bar chart",
    });
    svg.setAttribute("class", "chart");

    [0, 0.25, 0.5, 0.75, 1].forEach(function (t) {
      var y = pad.top + ih - ih * t;
      svg.appendChild(el("line", { x1: pad.left, x2: width - pad.right, y1: y, y2: y, class: "chart-grid" }));
      var label = el("text", { x: pad.left - 10, y: y + 4, class: "chart-tick", "text-anchor": "end" });
      label.textContent = t.toFixed(1);
      svg.appendChild(label);
    });

    var slot = iw / n;
    var bw = Math.min(28, Math.max(6, slot * 0.62));

    vals.forEach(function (v, i) {
      var x = pad.left + slot * i + (slot - bw) / 2;
      if (typeof v === "number") {
        var h = Math.max(2, v * ih);
        var bar = el("rect", {
          x: x,
          y: pad.top + ih - h,
          width: bw,
          height: h,
          rx: 3,
          fill: opts.color || "currentColor",
          class: "chart-bar",
        });
        bar.style.setProperty("--h", h);
        bar.style.setProperty("--y", pad.top + ih - h);
        bar.setAttribute("height", 0);
        bar.setAttribute("y", pad.top + ih);
        var title = el("title");
        title.textContent = "Case " + opts.labels[i] + ": " + v.toFixed(3);
        bar.appendChild(title);
        svg.appendChild(bar);
      } else {
        var miss = el("text", {
          x: x + bw / 2,
          y: pad.top + ih - 6,
          class: "chart-tick",
          "text-anchor": "middle",
        });
        miss.textContent = "n/a";
        svg.appendChild(miss);
      }
    });

    var labelEvery = n > 12 ? 2 : 1;
    vals.forEach(function (v, i) {
      if (i % labelEvery !== 0 && i !== n - 1) return;
      var t = el("text", {
        x: pad.left + slot * i + slot / 2,
        y: height - 14,
        class: "chart-tick",
        "text-anchor": "middle",
      });
      t.textContent = opts.labels[i];
      svg.appendChild(t);
    });

    host.appendChild(svg);
    requestAnimationFrame(function () {
      Array.prototype.forEach.call(svg.querySelectorAll(".chart-bar"), function (bar, i) {
        bar.style.transition = "height .6s cubic-bezier(.2,.7,.2,1) " + i * 0.015 + "s, y .6s cubic-bezier(.2,.7,.2,1) " + i * 0.015 + "s";
        bar.setAttribute("height", bar.style.getPropertyValue("--h"));
        bar.setAttribute("y", bar.style.getPropertyValue("--y"));
      });
    });
    return svg;
  }

  window.Charts = { lineChart: lineChart, barChart: barChart, ticks: niceTicks };
})();
