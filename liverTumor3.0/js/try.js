/* Upload validation, server call and slice viewer for try.html */
(function () {
  "use strict";

  var MAX_BYTES = 200 * 1024 * 1024;
  var MAX_DIM = 8192;
  var MIN_DIM = 4;
  var MAX_SPACING = 20;

  var input = document.getElementById("file-input");
  var dropzone = document.getElementById("dropzone");
  var fileRow = document.getElementById("file-row");
  var fileName = document.getElementById("file-name");
  var fileMeta = document.getElementById("file-meta");
  var clearBtn = document.getElementById("file-clear");
  var runBtn = document.getElementById("run-btn");
  var errorBox = document.getElementById("upload-error");
  var errorText = document.getElementById("upload-error-text");
  var progress = document.getElementById("progress");
  var progressBar = document.getElementById("progress-bar");
  var serverBadge = document.getElementById("server-state");
  var offlineNote = document.getElementById("offline-note");
  var resultEmpty = document.getElementById("result-empty");
  var resultBody = document.getElementById("result-body");
  var resultSub = document.getElementById("result-sub");
  var resultSource = document.getElementById("result-source");
  var resultNote = document.getElementById("result-note");
  var downloadLink = document.getElementById("download-mask");
  var volLiver = document.getElementById("vol-liver");
  var volTumor = document.getElementById("vol-tumor");
  var volWhole = document.getElementById("vol-whole");
  var unitLiver = document.getElementById("unit-liver");
  var unitTumor = document.getElementById("unit-tumor");
  var unitWhole = document.getElementById("unit-whole");
  var canvas = document.getElementById("viewer");
  var sliceRange = document.getElementById("slice-range");
  var sliceLabel = document.getElementById("slice-label");
  var modeMask = document.getElementById("mode-mask");
  var modeUnc = document.getElementById("mode-unc");
  var modeNote = document.getElementById("mode-note");
  var uncCard = document.getElementById("unc-card");
  var uncMean = document.getElementById("unc-mean");
  var uncLiver = document.getElementById("unc-liver");
  var uncTumor = document.getElementById("unc-tumor");
  var uncShare = document.getElementById("unc-share");
  var uncNote = document.getElementById("unc-note");
  var uncView = document.getElementById("unc-view");
  var morphCard = document.getElementById("morph-card");
  var morphLesions = document.getElementById("morph-lesions");
  var morphDiam = document.getElementById("morph-diam");
  var morphSph = document.getElementById("morph-sph");
  var morphSa = document.getElementById("morph-sa");
  var morphComp = document.getElementById("morph-comp");
  var morphCentroid = document.getElementById("morph-centroid");
  var morphNote = document.getElementById("morph-note");
  var burdenCard = document.getElementById("burden-card");
  var burdenBasis = document.getElementById("burden-basis");
  var burdenTumor = document.getElementById("burden-tumor");
  var burdenHealthy = document.getElementById("burden-healthy");
  var burdenSegTumor = document.getElementById("burden-seg-tumor");
  var burdenSegHealthy = document.getElementById("burden-seg-healthy");
  var burdenNote = document.getElementById("burden-note");
  var demoBtns = Array.prototype.slice.call(document.querySelectorAll(".demo-btn"));
  var exportBtn = document.getElementById("export-report");
  var printSheet = document.getElementById("print-sheet");
  var lastResult = null;

  var currentFile = null;
  var validToken = 0;
  var previewSlices = [];
  var previewW = 0;
  var previewH = 0;
  var viewMode = "mask";
  var serverReady = false;
  var serverStatus = "unknown";

  var CHECKS = ["ext", "size", "magic", "dims", "scan"];

  var IMAGE_EXT = /\.(png|jpe?g|webp)$/;
  var MAX_IMAGE_BYTES = 20 * 1024 * 1024;
  var MIN_SIDE = 64;
  var MAX_SIDE = 4096;
  var MIN_ASPECT = 0.33;
  var MAX_ASPECT = 3;
  var MIN_CONTRAST = 12;
  var MIN_DARK = 0.08;
  var MAX_CHROMA = 14;
  var MAX_BORDER = 110;
  var MIN_BRIGHT = 0.002;

  /* ---------- helpers ---------- */

  function rowFor(name) {
    return document.querySelector('.checks li[data-check="' + name + '"]');
  }

  function setState(name, state, detail) {
    var li = rowFor(name);
    if (!li) return;
    li.setAttribute("data-state", state);
    var mark = li.querySelector(".mark");
    mark.textContent = state === "ok" ? "✓" : state === "fail" ? "✕" : state === "run" ? "◔" : "•";
    var target = li.querySelector("span:last-child");
    var base = target.getAttribute("data-base");
    if (!base) {
      base = target.innerHTML;
      target.setAttribute("data-base", base);
    }
    target.innerHTML = detail ? base + ' <span class="mono" style="color:var(--muted-2)">— ' + detail + "</span>" : base;
  }

  function resetChecks() {
    CHECKS.forEach(function (c) {
      setState(c, "idle");
    });
  }

  function showError(msg, warn) {
    errorText.textContent = msg;
    errorBox.classList.add("is-on");
    errorBox.classList.toggle("alert--warn", !!warn);
    errorBox.classList.toggle("alert--error", !warn);
  }

  function hideError() {
    errorBox.classList.remove("is-on");
  }

  function bytes(n) {
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + " MB";
    return (n / 1024 / 1024 / 1024).toFixed(2) + " GB";
  }

  function firstBytes(file, count) {
    return file.slice(0, count).arrayBuffer();
  }

  /* ---------- NIfTI header parsing ---------- */

  function parseNifti(buf) {
    var view = new DataView(buf);
    var little = null;
    if (buf.byteLength >= 348 && view.getInt32(0, true) === 348) little = true;
    else if (buf.byteLength >= 348 && view.getInt32(0, false) === 348) little = false;
    if (little === null) {
      if (buf.byteLength >= 540 && view.getInt32(0, true) === 540) little = true;
      else if (buf.byteLength >= 540 && view.getInt32(0, false) === 540) little = false;
    }
    if (little === null) return null;

    var v2 = view.getInt32(0, little) === 540;
    var dims = [];
    var pixdim = [];
    var i;

    if (!v2) {
      for (i = 0; i < 8; i++) dims.push(view.getInt16(40 + i * 2, little));
      for (i = 0; i < 8; i++) pixdim.push(view.getFloat32(76 + i * 4, little));
    } else {
      for (i = 0; i < 8; i++) dims.push(Number(view.getBigInt64(16 + i * 8, little)));
      for (i = 0; i < 8; i++) pixdim.push(view.getFloat64(104 + i * 8, little));
    }
    var datatype = v2 ? view.getInt16(12, little) : view.getInt16(70, little);
    var bitpix = v2 ? view.getInt16(14, little) : view.getInt16(72, little);
    return { version: v2 ? 2 : 1, little: little, dims: dims, pixdim: pixdim, datatype: datatype, bitpix: bitpix };
  }

  var KNOWN_TYPES = {
    2: "uint8", 4: "int16", 8: "int32", 16: "float32", 64: "float64",
    256: "int8", 512: "uint16", 768: "uint32", 1024: "int64", 1280: "uint64",
    1536: "float128", 1792: "complex128", 2048: "complex256", 2304: "rgba32"
  };

  function gunzipHead(file) {
    if (typeof DecompressionStream !== "function") return Promise.resolve(null);
    var slice = file.slice(0, Math.min(file.size, 4 * 1024 * 1024));
    var reader = slice.stream().pipeThrough(new DecompressionStream("gzip")).getReader();
    var chunks = [];
    var total = 0;

    function pump() {
      return reader.read().then(function (res) {
        if (res.done) return finish();
        chunks.push(res.value);
        total += res.value.length;
        if (total >= 1024) {
          return reader.cancel().catch(function () {}).then(finish);
        }
        return pump();
      });
    }

    function finish() {
      var size = Math.min(total, 1024);
      var out = new Uint8Array(size);
      var offset = 0;
      for (var i = 0; i < chunks.length && offset < size; i++) {
        var take = Math.min(chunks[i].length, size - offset);
        out.set(chunks[i].subarray(0, take), offset);
        offset += take;
      }
      return out.buffer;
    }

    return pump().catch(function () {
      return total > 0 ? finish() : null;
    });
  }

  /* ---------- validation ---------- */

  function fmtSpacing(sp) {
    return sp.map(function (v) { return v.toFixed(2); }).join(" × ") + " mm";
  }

  function validate(file) {
    return IMAGE_EXT.test((file.name || "").toLowerCase()) ? validateImage(file) : validateNifti(file);
  }

  function validateNifti(file) {
    var token = ++validToken;
    var stale = function () { return token !== validToken; };
    hideError();
    runBtn.disabled = true;

    // 1. extension
    var name = (file.name || "").toLowerCase();
    var isGz = name.endsWith(".gz");
    var okExt = name.endsWith(".nii") || name.endsWith(".nii.gz");
    if (okExt) setState("ext", "ok");
    else {
      setState("ext", "fail");
      setSkip();
      showError("“" + file.name + "” is not a supported file. Use a CT picture (.png, .jpg, .jpeg, .webp) or a NIfTI volume (.nii, .nii.gz). A .zip archive must be unpacked first.");
      return Promise.resolve(false);
    }

    // 2. size
    if (file.size <= 0) {
      setState("size", "fail", "empty");
      showError("The file is empty (0 bytes).");
      return Promise.resolve(false);
    }
    if (file.size > MAX_BYTES) {
      setState("size", "fail", bytes(file.size));
      showError("The file is " + bytes(file.size) + ". The limit is 200 MB. Crop or resample the volume, or gzip it.");
      return Promise.resolve(false);
    }
    setState("size", "ok", bytes(file.size));

    // 3-5 need the header
    setState("magic", "run");
    setState("dims", "skip");
    setState("scan", "skip");

    return firstBytes(file, 512)
      .then(function (buf) {
        if (stale()) return null;
        var bytesView = new Uint8Array(buf);
        var gz = bytesView.length > 2 && bytesView[0] === 0x1f && bytesView[1] === 0x8b;
        var niftiGz = isGz;
        if (niftiGz && !gz) {
          showError("The file name ends in .nii.gz but the file is not gzip data. Rename it to .nii, or gzip it again.");
          setState("magic", "fail", "not gzip");
          return null;
        }
        if (!niftiGz && gz) {
          showError("The file is gzip data but the name does not end in .nii.gz. Rename it to add the .gz suffix.");
          setState("magic", "fail", "gzip without .gz");
          return null;
        }
        return gz ? gunzipHead(file) : buf;
      })
      .then(async function (raw) {
        if (stale() || raw === null) return null;
        if (!raw || raw.byteLength < 348) {
          setState("magic", "fail", "too short");
          showError("The file is too short to hold a NIfTI header (less than 348 bytes).");
          return null;
        }
        if (raw.byteLength >= 4) {
          var dv = new DataView(raw);
          var le = dv.getInt32(0, true);
          var be = dv.getInt32(0, false);
          if (le !== 348 && le !== 540 && be !== 348 && be !== 540) {
            setState("magic", "fail", "bad sizeof_hdr");
            showError("This is not a NIfTI-1 or NIfTI-2 volume (the header does not start with 348 or 540). Convert the scan with dcm2niix first.");
            return null;
          }
        }
        var hdr = parseNifti(raw);
        if (!hdr) {
          setState("magic", "fail", "unreadable header");
          showError("The NIfTI header could not be read.");
          return null;
        }
        var typeName = KNOWN_TYPES[hdr.datatype];
        if (!typeName || !(hdr.bitpix > 0)) {
          setState("magic", "fail", "datatype " + hdr.datatype);
          showError("The header reports an unknown voxel type (" + hdr.datatype + "). Re-export the volume as a standard NIfTI.");
          return null;
        }
        setState("magic", "ok", "NIfTI-" + hdr.version + " · " + typeName);

        // dims
        var z = hdr.dims[3] || 0;
        var y = hdr.dims[2] || 0;
        var x = hdr.dims[1] || 0;
        var ndim = hdr.dims[0];
        if (ndim !== 3 && !(ndim === 4 && hdr.dims[4] === 1)) {
          setState("dims", "fail", "dim[0]=" + ndim);
          showError(ndim < 3
            ? "The header says this is a " + ndim + "D image. A 3D CT volume is required."
            : "The header says this is a 4D volume (" + ndim + "D). Export a single 3D volume.");
          return null;
        }
        var badDim = [x, y, z].some(function (d) { return !isFinite(d) || d < MIN_DIM || d > MAX_DIM; });
        if (badDim) {
          setState("dims", "fail", x + "×" + y + "×" + z);
          showError("The volume size " + x + " × " + y + " × " + z + " is not plausible. Each axis must be between " + MIN_DIM + " and " + MAX_DIM + " voxels.");
          return null;
        }
        var expected = 352 + x * y * z * (hdr.bitpix / 8);
        if (expected > 4.2e9) {
          setState("dims", "fail", "volume too large");
          showError("A volume of " + x + " × " + y + " × " + z + " voxels is too large to process. Downsample it first.");
          return null;
        }
        var actual = file.size;
        if (isGz) {
          var tail = await file.slice(Math.max(0, file.size - 4)).arrayBuffer();
          if (tail.byteLength === 4) actual = new DataView(tail).getUint32(0, true);
        }
        if (actual > 0 && expected > actual * 1.05) {
          setState("dims", "fail", "header/data mismatch");
          showError("The header claims " + x + " × " + y + " × " + z + " voxels, but the file holds too little data for that. The file is probably truncated — copy it again.");
          return null;
        }
        setState("dims", "ok", x + " × " + y + " × " + z + " (" + z + " slices)");

        // spacing
        var sp = [hdr.pixdim[1], hdr.pixdim[2], hdr.pixdim[3]];
        var badSp = sp.some(function (v) { return !isFinite(v) || v <= 0 || v > MAX_SPACING; });
        if (badSp) {
          setState("scan", "fail", sp.join(" / "));
          showError("The voxel spacing " + sp.map(function (v) { return Number(v).toFixed(2); }).join(" / ") + " mm is not usable. Spacing must be positive and below 20 mm on each axis.");
          return null;
        }
        setState("scan", "ok", fmtSpacing(sp));

        fileMeta.textContent = bytes(file.size) + " · " + x + "×" + y + "×" + z + " · " + fmtSpacing(sp);
        runBtn.disabled = !serverReady;
        hideError();
        if (!serverReady) {
          showError(serverStatus === "nomodel"
            ? "The scan passed every check, but the model is not loaded. Put liver_segmentation_unet.keras next to server.py and restart the server."
            : "The scan passed every check, but the Python server is not reachable. Start it with “python server.py” in the website folder, then reload this page.", true);
        }
        return true;
      });
  }

  /* ---------- picture checks (mirror ctcheck.py) ---------- */

  function imageKind(name) {
    if (name.endsWith(".png")) return "png";
    if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "jpeg";
    if (name.endsWith(".webp")) return "webp";
    return null;
  }

  function sniffImage(u8) {
    if (u8.length >= 8 && u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47) return "png";
    if (u8.length >= 3 && u8[0] === 0xff && u8[1] === 0xd8 && u8[2] === 0xff) return "jpeg";
    if (u8.length >= 12 && u8[0] === 0x52 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x46 &&
        u8[8] === 0x57 && u8[9] === 0x45 && u8[10] === 0x42 && u8[11] === 0x50) return "webp";
    return null;
  }

  function decodeImage(file) {
    return createImageBitmap(file).then(function (bmp) {
      var scale = Math.min(1, 192 / Math.max(bmp.width, bmp.height));
      var w = Math.max(1, Math.round(bmp.width * scale));
      var h = Math.max(1, Math.round(bmp.height * scale));
      var c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      var ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(bmp, 0, 0, w, h);
      var data = ctx.getImageData(0, 0, w, h).data;
      var out = { width: bmp.width, height: bmp.height, w: w, h: h, data: data };
      if (bmp.close) bmp.close();
      return out;
    });
  }

  function scanStats(img) {
    var w = img.w, h = img.h, px = img.data;
    var n = 0, sum = 0, sq = 0, dark = 0, bright = 0, chroma = 0;
    var borderSum = 0, borderN = 0;
    var bx = Math.max(1, Math.round(w * 0.05));
    var by = Math.max(1, Math.round(h * 0.05));
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var o = (y * w + x) * 4;
        var r = px[o], g = px[o + 1], b = px[o + 2];
        var mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
        var mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
        chroma += mx - mn;
        var v = r * 0.299 + g * 0.587 + b * 0.114;
        sum += v;
        sq += v * v;
        n++;
        if (v < 40) dark++;
        if (v > 180) bright++;
        if (x < bx || x >= w - bx || y < by || y >= h - by) {
          borderSum += v;
          borderN++;
        }
      }
    }
    var mean = sum / n;
    return {
      mean: mean,
      contrast: Math.sqrt(Math.max(0, sq / n - mean * mean)),
      dark: dark / n,
      bright: bright / n,
      chroma: chroma / n,
      border: borderN ? borderSum / borderN : 255
    };
  }

  function validateImage(file) {
    var token = ++validToken;
    var stale = function () { return token !== validToken; };
    hideError();
    runBtn.disabled = true;

    var name = (file.name || "").toLowerCase();
    var kind = imageKind(name);
    if (!kind) {
      setState("ext", "fail");
      setSkip();
      showError("“" + file.name + "” is not a supported file. Use a CT picture (.png, .jpg, .jpeg, .webp) or a NIfTI volume (.nii, .nii.gz).");
      return Promise.resolve(false);
    }
    setState("ext", "ok", "." + kind);

    if (file.size <= 0) {
      setState("size", "fail", "empty");
      showError("The file is empty (0 bytes).");
      return Promise.resolve(false);
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setState("size", "fail", bytes(file.size));
      showError("The picture is " + bytes(file.size) + ". The limit is 20 MB. Save it smaller and try again.");
      return Promise.resolve(false);
    }
    setState("size", "ok", bytes(file.size));

    setState("magic", "run");
    setState("dims", "skip");
    setState("scan", "skip");

    return firstBytes(file, 16)
      .then(function (buf) {
        if (stale()) return null;
        var found = sniffImage(new Uint8Array(buf));
        if (!found) {
          setState("magic", "fail", "not a picture");
          showError("This file is not a real PNG, JPEG or WebP picture, even though the name says so.");
          return null;
        }
        if (found !== kind) {
          setState("magic", "fail", "." + kind + " holds " + found);
          showError("The file is named ." + kind + " but holds " + found.toUpperCase() + " data. Rename it with the right suffix, or export it again.");
          return null;
        }
        setState("magic", "ok", found.toUpperCase());
        return decodeImage(file);
      })
      .then(function (img) {
        if (stale() || !img) return null;

        if (img.width < MIN_SIDE || img.height < MIN_SIDE) {
          setState("dims", "fail", img.width + "×" + img.height);
          showError("The picture is " + img.width + " × " + img.height + " pixels. It must be at least " + MIN_SIDE + " × " + MIN_SIDE + ".");
          return null;
        }
        if (img.width > MAX_SIDE || img.height > MAX_SIDE) {
          setState("dims", "fail", img.width + "×" + img.height);
          showError("The picture is " + img.width + " × " + img.height + " pixels. The limit is " + MAX_SIDE + " × " + MAX_SIDE + ".");
          return null;
        }
        var aspect = img.width / img.height;
        if (aspect < MIN_ASPECT || aspect > MAX_ASPECT) {
          setState("dims", "fail", "aspect " + aspect.toFixed(2));
          showError("The picture is " + img.width + " × " + img.height + ", which is too wide or too tall for a CT slice.");
          return null;
        }
        setState("dims", "ok", img.width + " × " + img.height);

        setState("scan", "run");
        var st = scanStats(img);
        if (st.chroma > MAX_CHROMA) {
          setState("scan", "fail", "colour");
          showError("This is a colour picture. A CT slice is greyscale.");
          return null;
        }
        if (st.border > MAX_BORDER) {
          setState("scan", "fail", "light edge");
          showError("There is no dark edge around the picture. A CT slice has black air around the body, so a screenshot of a page or a photo of a screen is not accepted.");
          return null;
        }
        if (st.dark < MIN_DARK) {
          setState("scan", "fail", Math.round(st.dark * 100) + "% dark");
          showError("The picture has almost no dark background. A CT slice is mostly black around the body.");
          return null;
        }
        if (st.contrast < MIN_CONTRAST) {
          setState("scan", "fail", "flat");
          showError("The picture is nearly one flat tone. A CT slice shows tissue, bone and air.");
          return null;
        }
        if (st.bright < MIN_BRIGHT) {
          setState("scan", "fail", "too dark");
          showError("The picture is too dark and has no bright tissue or bone. It does not look like a CT slice.");
          return null;
        }
        setState("scan", "ok", "CT-like · " + Math.round(st.dark * 100) + "% dark");

        fileMeta.textContent = bytes(file.size) + " · " + img.width + "×" + img.height + " · one slice";
        runBtn.disabled = !serverReady;
        hideError();
        if (!serverReady) {
          showError(serverStatus === "nomodel"
            ? "The picture passed every check, but the model is not loaded. Put liver_segmentation_unet.keras next to server.py and restart the server."
            : "The picture passed every check, but the Python server is not reachable. Start it with “python server.py” in the website folder, then reload this page.", true);
        }
        return true;
      })
      .catch(function () {
        if (stale()) return null;
        setState("magic", "fail", "unreadable");
        showError("The picture could not be opened. The file may be damaged, or it is not really a picture.");
        return null;
      });
  }

  function setSkip() {
    setState("size", "skip");
    setState("magic", "skip");
    setState("dims", "skip");
    setState("scan", "skip");
  }

  function accept(file) {
    if (!file) return;
    currentFile = file;
    fileName.textContent = file.name;
    fileMeta.textContent = bytes(file.size);
    fileRow.hidden = false;
    resetChecks();
    validate(file);
  }

  function clearFile() {
    validToken++;
    currentFile = null;
    input.value = "";
    fileRow.hidden = true;
    resetChecks();
    hideError();
    runBtn.disabled = true;
  }

  /* ---------- server ---------- */

  function checkServer() {
    return fetch("api/info", { headers: { Accept: "application/json" } })
      .then(function (r) {
        if (!r.ok) throw new Error("status " + r.status);
        return r.json();
      })
      .then(function (info) {
        var model = !!(info && info.model_loaded);
        serverReady = model;
        serverStatus = model ? "ok" : "nomodel";
        serverBadge.textContent = model ? "Server ready" : "Server on · model missing";
        serverBadge.className = "badge " + (model ? "badge--ok" : "badge--warn");
        if (!model) {
          offlineNote.querySelector("#offline-text").innerHTML =
            "The server is running but <code>liver_segmentation_unet.keras</code> is not next to <code>server.py</code>. Add the model file, then reload.";
        } else {
          offlineNote.style.display = "none";
        }
        if (currentFile && runBtn.disabled) validate(currentFile);
      })
      .catch(function () {
        serverReady = false;
        serverStatus = "offline";
        serverBadge.textContent = "Server offline";
        serverBadge.className = "badge";
      });
  }

  function setProgress(pct) {
    progress.classList.add("is-on");
    progressBar.style.width = pct + "%";
    progress.setAttribute("aria-valuenow", String(Math.round(pct)));
  }

  function runInference() {
    if (!currentFile || !serverReady) return;
    hideError();
    runBtn.disabled = true;
    runBtn.textContent = "Running…";
    setProgress(6);
    resultSub.textContent = "Working on " + currentFile.name + " …";
    resultEmpty.hidden = true;
    resultBody.hidden = true;

    var xhr = new XMLHttpRequest();
    xhr.open("POST", "api/segment");
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.setRequestHeader("X-File-Name", encodeURIComponent(currentFile.name));
    xhr.responseType = "json";

    xhr.upload.onprogress = function (e) {
      if (e.lengthComputable) setProgress(5 + (e.loaded / e.total) * 45);
    };

    xhr.upload.onload = function () {
      setProgress(55);
      resultSub.textContent = "Upload complete. Running the model — this can take a few minutes on a CPU.";
    };

    var slow = setInterval(function () {
      var now = parseInt(progress.getAttribute("aria-valuenow"), 10) || 55;
      if (now < 92) setProgress(Math.min(92, now + 1));
    }, 2000);

    xhr.onload = function () {
      clearInterval(slow);
      var body = xhr.response || {};
      if (xhr.status >= 200 && xhr.status < 300) {
        setProgress(100);
        progress.classList.add("is-done");
        renderResult(body);
      } else {
        setProgress(0);
        progress.classList.remove("is-on");
        resultSub.textContent = "Volumes, mask download and a slice viewer appear here.";
        resultEmpty.hidden = false;
        showError(body.detail || "The server rejected the request (HTTP " + xhr.status + ").");
      }
      finishRun();
    };

    xhr.onerror = function () {
      clearInterval(slow);
      setProgress(0);
      progress.classList.remove("is-on");
      resultEmpty.hidden = false;
      showError("The connection to the server failed. Check that it is still running, then try again.");
      finishRun();
    };

    xhr.send(currentFile);
  }

  function finishRun() {
    runBtn.textContent = "Run segmentation";
    runBtn.disabled = !currentFile || !serverReady;
  }

  /* ---------- result rendering ---------- */

  function renderResult(data, demo) {
    lastResult = { data: data, demo: demo || null };
    var isSlice = data.kind === "slice";
    resultSub.textContent = demo ? demo.label + " \u00b7 saved result" : "Prediction finished.";

    if (isSlice) {
      var px = data.pixels || {};
      volLiver.textContent = px.liver != null ? px.liver.toLocaleString() : "—";
      volTumor.textContent = px.tumor != null ? px.tumor.toLocaleString() : "—";
      volWhole.textContent = px.whole != null ? px.whole.toLocaleString() : "—";
      unitLiver.textContent = "pixels";
      unitTumor.textContent = "pixels";
      unitWhole.textContent = "pixels";
      renderBurden(px.whole, px.tumor, true);
    } else {
      var vol = data.volumes || {};
      volLiver.textContent = vol.liver_ml != null ? vol.liver_ml : "—";
      volTumor.textContent = vol.tumor_ml != null ? vol.tumor_ml : "—";
      volWhole.textContent = vol.whole_liver_ml != null ? vol.whole_liver_ml : "—";
      unitLiver.textContent = "mL";
      unitTumor.textContent = "mL";
      unitWhole.textContent = "mL";
      renderBurden(vol.whole_liver_ml, vol.tumor_ml, false);
    }

    resultSource.textContent = data.shape ? data.shape.join(" × ") : "done";
    resultNote.textContent = isSlice
      ? "One picture in: the model saw that slice repeated to fill its 5-slice window. A picture holds no voxel spacing, so the counts are pixels, not mL. Use a NIfTI volume for real volumes. Research output only — not for diagnosis."
      : "Voxel volume " + (data.voxel_ml != null ? data.voxel_ml.toFixed(4) : "—") + " mL · spacing " +
        (data.spacing_xyz ? data.spacing_xyz.map(function (v) { return v.toFixed(2); }).join(" × ") + " mm" : "—") +
        ". Research output only — not for diagnosis.";

    if (data.mask_url) {
      downloadLink.href = data.mask_url;
      downloadLink.hidden = false;
      downloadLink.setAttribute("download", "liver_mask.nii.gz");
    } else {
      downloadLink.hidden = true;
    }

    if (demo) {
      resultSource.textContent = "Demo \u00b7 slice " + demo.slice;
      resultNote.textContent = "A saved answer from the model on this real test slice. Nothing was uploaded, and the model did not run again. Counts are pixels in one slice. Research output only \u2014 not a diagnosis.";
    }

    renderUncertainty(data.uncertainty, isSlice);
    renderMorphology(data.morphology, isSlice);

    if (data.preview && data.preview.slices && data.preview.slices.length) {
      previewW = data.preview.width;
      previewH = data.preview.height;
      previewSlices = data.preview.slices;
      sliceRange.max = String(previewSlices.length - 1);
      sliceRange.value = "0";
      setMode("mask");
      drawSlice(0);
    }

    resultEmpty.hidden = true;
    resultBody.hidden = false;
    resultBody.scrollIntoView({ behavior: Site.reduceMotion ? "auto" : "smooth", block: "nearest" });
  }

  function pct(v) {
    return v == null ? "—" : Math.round(v * 100) + "%";
  }

  function renderUncertainty(u, isSlice) {
    if (!u) {
      uncCard.hidden = true;
      return;
    }
    uncCard.hidden = false;
    uncMean.textContent = u.mean != null ? u.mean.toFixed(2) : "—";
    uncLiver.textContent = u.liver_mean != null ? u.liver_mean.toFixed(2) : "—";
    uncTumor.textContent = u.tumor_mean != null ? u.tumor_mean.toFixed(2) : "—";
    uncShare.textContent = u.uncertain_share != null ? pct(u.uncertain_share) : "—";
    var thr = u.threshold != null ? u.threshold : 0.35;
    uncNote.textContent = isSlice
      ? "A heat point is the entropy of the three class scores at that pixel. The heat stays inside the predicted liver and tumor mask. Warm areas are places where the model is not sure. One picture gives no 3D context, so uncertainty is higher than for a whole volume. \u201cUnsure liver voxels\u201d counts pixels of the predicted liver above " + thr + "."
      : "A heat point is the entropy of the three class scores at that voxel. The heat stays inside the predicted liver and tumor mask. Warm areas are places where the model is not sure, and the mask there is less reliable. \u201cUnsure liver voxels\u201d counts voxels of the predicted liver above " + thr + ".";
  }

  function renderMorphology(m, isSlice) {
    if (!morphCard) return;
    if (!m) {
      morphCard.hidden = true;
      return;
    }
    morphCard.hidden = false;
    morphLesions.textContent = m.lesions != null ? m.lesions : "—";
    if (isSlice) {
      morphDiam.textContent = m.largest_diameter_px != null ? m.largest_diameter_px + " px" : "—";
      morphSph.textContent = m.avg_circularity != null ? m.avg_circularity.toFixed(2) : "—";
      morphSa.textContent = m.perimeter_px != null ? m.perimeter_px + " px" : "—";
      morphComp.textContent = m.avg_compactness != null ? m.avg_compactness.toFixed(2) : "—";
      morphCentroid.textContent = m.centroid_yx ? m.centroid_yx.map(function (v) { return Math.round(v); }).join(", ") : "—";
      morphNote.textContent = "Shape descriptors for the predicted tumor in this slice (pixels). Circularity 1 = perfect circle. Research output only — not a diagnosis.";
    } else {
      morphDiam.textContent = m.largest_diameter_mm != null ? m.largest_diameter_mm + " mm" : "—";
      morphSph.textContent = m.avg_sphericity != null ? m.avg_sphericity.toFixed(2) : "—";
      morphSa.textContent = m.surface_area_mm2 != null ? Number(m.surface_area_mm2).toLocaleString() + " mm\u00b2" : "—";
      morphComp.textContent = m.avg_compactness != null ? m.avg_compactness.toFixed(2) : "—";
      morphCentroid.textContent = m.centroid_zyx ? m.centroid_zyx.map(function (v) { return Math.round(v); }).join(", ") : "—";
      morphNote.textContent = "Shape descriptors for the predicted tumor (3D). Sphericity 1 = perfect sphere. Research output only — not a diagnosis.";
    }
  }

  function reportRow(tbody, label, value) {
    var tr = document.createElement("tr");
    var th = document.createElement("th");
    th.textContent = label;
    var td = document.createElement("td");
    td.textContent = value == null || value === "" ? "—" : String(value);
    tr.appendChild(th);
    tr.appendChild(td);
    tbody.appendChild(tr);
  }

  function exportReport() {
    if (!lastResult || !printSheet) return;
    var d = lastResult.data;
    var demo = lastResult.demo;
    var isSlice = d.kind === "slice";
    var unit = isSlice ? "px" : "mL";
    var raw = isSlice ? (d.pixels || {}) : (d.volumes || {});
    var liver = isSlice ? raw.liver : raw.liver_ml;
    var tumor = isSlice ? raw.tumor : raw.tumor_ml;
    var whole = isSlice ? raw.whole : raw.whole_liver_ml;
    var burden = whole > 0 && tumor != null ? (tumor / whole) * 100 : null;
    var m = d.morphology || {};
    var u = d.uncertainty || {};
    var label = demo
      ? demo.label + " (saved demo)"
      : (d.source_file || (currentFile && currentFile.name) || "upload");
    var shown = viewMode === "unc";

    document.getElementById("ps-date").textContent = new Date().toLocaleString();
    document.getElementById("ps-meta").textContent = label + (isSlice ? " · one CT slice" : " · NIfTI volume");
    document.getElementById("ps-caption").textContent = shown
      ? "Uncertainty heatmap: blue is sure, red is unsure."
      : "Colour mask: red is liver, yellow is tumor.";
    document.getElementById("ps-image").src = canvas.toDataURL("image/png");

    var num = function (v) {
      return v == null ? "—" : Number(v).toLocaleString() + " " + unit;
    };
    var tbody = document.getElementById("ps-rows");
    tbody.innerHTML = "";
    reportRow(tbody, "Input", label);
    reportRow(tbody, "Liver", num(liver));
    reportRow(tbody, "Tumor", num(tumor));
    reportRow(tbody, "Whole liver", num(whole));
    reportRow(tbody, "Tumor burden", burden != null ? burden.toFixed(1) + " %" : "—");
    reportRow(tbody, "Healthy remnant", burden != null ? (100 - burden).toFixed(1) + " %" : "—");
    reportRow(tbody, "Lesions", m.lesions);
    reportRow(tbody, "Largest lesion diameter", isSlice
      ? (m.largest_diameter_px != null ? m.largest_diameter_px + " px" : null)
      : (m.largest_diameter_mm != null ? m.largest_diameter_mm + " mm" : null));
    reportRow(tbody, isSlice ? "Average circularity" : "Average sphericity",
      (isSlice ? m.avg_circularity : m.avg_sphericity) != null
        ? Number(isSlice ? m.avg_circularity : m.avg_sphericity).toFixed(2) : null);
    reportRow(tbody, isSlice ? "Lesion perimeter" : "Surface area", isSlice
      ? (m.perimeter_px != null ? m.perimeter_px + " px" : null)
      : (m.surface_area_mm2 != null ? Number(m.surface_area_mm2).toLocaleString() + " mm\u00b2" : null));
    reportRow(tbody, "Mean uncertainty inside liver", u.liver_mean != null ? u.liver_mean.toFixed(2) : null);
    reportRow(tbody, "Unsure liver " + (isSlice ? "pixels" : "voxels"),
      u.uncertain_share != null ? Math.round(u.uncertain_share * 100) + " %" : null);

    window.print();
  }

  if (exportBtn) exportBtn.addEventListener("click", exportReport);

  function loadDemo(btn) {
    var id = btn.getAttribute("data-case");
    var label = btn.querySelector("b").textContent;
    demoBtns.forEach(function (b) { b.classList.toggle("is-on", b === btn); });
    hideError();
    resultEmpty.hidden = true;
    resultBody.hidden = true;
    resultSub.textContent = "Loading " + label + " \u2026";
    fetch("assets/demo/case" + id + ".json", { cache: "no-store" })
      .then(function (r) {
        if (!r.ok) throw new Error("status " + r.status);
        return r.json();
      })
      .then(function (data) {
        renderResult(data, { id: id, label: label, slice: data.slice_no });
      })
      .catch(function () {
        resultEmpty.hidden = false;
        resultSub.textContent = "Volumes, mask download and a slice viewer appear here.";
        showError("The saved demo file did not load. Check that assets/demo/case" + id + ".json is in the project folder.");
      });
  }

  demoBtns.forEach(function (btn) {
    btn.addEventListener("click", function () { loadDemo(btn); });
  });

  function renderBurden(whole, tumor, isSlice) {
    if (!burdenCard) return;
    if (!(whole > 0) || tumor == null) {
      burdenCard.hidden = true;
      return;
    }
    var burden = Math.max(0, Math.min(100, (tumor / whole) * 100));
    var remnant = 100 - burden;
    var dp = burden < 1 ? 2 : 1;
    burdenCard.hidden = false;
    burdenTumor.textContent = burden.toFixed(dp) + "%";
    burdenHealthy.textContent = remnant.toFixed(dp) + "%";
    var w = burden === 0 ? 0 : Math.max(1.5, burden);
    burdenSegTumor.style.width = w + "%";
    burdenSegHealthy.style.width = (100 - w) + "%";
    burdenBasis.textContent = isSlice
      ? "share of the liver in this picture"
      : "share of the whole liver volume";
    burdenNote.textContent = isSlice
      ? "Tumor burden = tumor pixels ÷ liver pixels in this picture × 100. One slice does not show the whole tumor. Research output only — not a surgical plan or a diagnosis."
      : "Tumor burden = tumor volume ÷ whole liver volume × 100. Healthy remnant = 100% − tumor burden. This compares two parts of the same scan. It is not a surgical remnant plan. Research output only — not a diagnosis.";
  }

  /* blue -> cyan -> yellow -> red, for the entropy value */
  function heat(t) {
    var stops = [
      [60, 110, 255],
      [60, 200, 235],
      [250, 230, 60],
      [255, 70, 60],
    ];
    t = Math.pow(Math.max(0, Math.min(1, t)), 0.6);
    var x = t * (stops.length - 1);
    var i = Math.min(stops.length - 2, Math.floor(x));
    var f = x - i;
    var a = stops[i], b = stops[i + 1];
    return [
      Math.round(a[0] + (b[0] - a[0]) * f),
      Math.round(a[1] + (b[1] - a[1]) * f),
      Math.round(a[2] + (b[2] - a[2]) * f),
    ];
  }

  function setMode(mode) {
    viewMode = mode;
    var isUnc = mode === "unc";
    modeMask.classList.toggle("is-on", !isUnc);
    modeUnc.classList.toggle("is-on", isUnc);
    modeMask.setAttribute("aria-pressed", String(!isUnc));
    modeUnc.setAttribute("aria-pressed", String(isUnc));
    modeNote.textContent = isUnc
      ? "Entropy overlay \u00b7 blue sure, red unsure"
      : "Liver and tumor overlay";
    uncView.innerHTML = isUnc
      ? 'Show mask <span aria-hidden="true">\u2192</span>'
      : 'Show heatmap <span aria-hidden="true">\u2192</span>';
    if (previewSlices.length) drawSlice(parseInt(sliceRange.value, 10) || 0);
  }

  function b64ToBytes(b64) {
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function drawSlice(index) {
    var s = previewSlices[index];
    if (!s) return;
    var ctx = canvas.getContext("2d");
    canvas.width = previewW;
    canvas.height = previewH;
    var ct = b64ToBytes(s.ct);
    var mask = b64ToBytes(s.mask);
    var unc = viewMode === "unc" && s.unc ? b64ToBytes(s.unc) : null;
    var img = ctx.createImageData(previewW, previewH);
    var colors = { 1: [230, 57, 70], 2: [255, 221, 51] };
    for (var i = 0; i < previewW * previewH; i++) {
      var g = ct[i];
      var r = g, gg = g, b = g;

      if (unc) {
        var raw = unc[i] / 255;
        var um = mask[i];
        if ((um === 1 || um === 2) && raw > 0.015) {
          var hc = heat(raw);
          var alpha = Math.min(0.88, 0.34 + raw * 0.9);
          r = Math.round(g * (1 - alpha) + hc[0] * alpha);
          gg = Math.round(g * (1 - alpha) + hc[1] * alpha);
          b = Math.round(g * (1 - alpha) + hc[2] * alpha);
        }
      } else {
        var m = mask[i];
        if (m === 1 || m === 2) {
          var c = colors[m];
          r = Math.round(g * 0.42 + c[0] * 0.58);
          gg = Math.round(g * 0.42 + c[1] * 0.58);
          b = Math.round(g * 0.42 + c[2] * 0.58);
        }
      }

      var o = i * 4;
      img.data[o] = r;
      img.data[o + 1] = gg;
      img.data[o + 2] = b;
      img.data[o + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    sliceLabel.textContent = (index + 1) + " / " + previewSlices.length;
  }

  /* ---------- events ---------- */

  if (input) {
    input.addEventListener("change", function () {
      accept(input.files && input.files[0]);
    });
  }

  ["dragenter", "dragover"].forEach(function (type) {
    dropzone.addEventListener(type, function (e) {
      e.preventDefault();
      dropzone.classList.add("is-over");
    });
  });

  ["dragleave", "drop"].forEach(function (type) {
    dropzone.addEventListener(type, function (e) {
      e.preventDefault();
      dropzone.classList.remove("is-over");
    });
  });

  dropzone.addEventListener("drop", function (e) {
    var files = e.dataTransfer && e.dataTransfer.files;
    if (!files || !files.length) return;
    if (files.length > 1) {
      showError("Drop one scan at a time. You dropped " + files.length + " files.");
      return;
    }
    accept(files[0]);
  });

  dropzone.addEventListener("keydown", function (e) {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      input.click();
    }
  });

  document.addEventListener("dragover", function (e) { e.preventDefault(); });
  document.addEventListener("drop", function (e) { e.preventDefault(); });

  clearBtn.addEventListener("click", function (e) {
    e.preventDefault();
    e.stopPropagation();
    clearFile();
  });

  runBtn.addEventListener("click", runInference);

  modeMask.addEventListener("click", function () { setMode("mask"); });
  modeUnc.addEventListener("click", function () { setMode("unc"); });
  uncView.addEventListener("click", function () {
    setMode(viewMode === "unc" ? "mask" : "unc");
    document.querySelector(".viewer").scrollIntoView({
      behavior: Site.reduceMotion ? "auto" : "smooth",
      block: "center",
    });
  });

  sliceRange.addEventListener("input", function () {
    drawSlice(parseInt(sliceRange.value, 10));
  });

  checkServer();
})();
