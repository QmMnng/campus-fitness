/* ==========================================================================
   登记与录入工作台逻辑（纯静态免登录通用版）
   核心功能：扫码登记、多码图识别、手动补录、JSON/CSV 名单导入导出、
             按项目录分校验、成绩修改/删除与 CSV 导出
   ========================================================================== */

const people = new Map();  // 编号 -> { no, name, source }
const results = new Map(); // "编号#项目ID" -> { no, p, display, raw, t }

let grading = false;
let lastScanKey = null;
let emptyFrames = 0;
let epoch = 0;
let sessionId = 0;
let mediaStream = null;
let useFrontCamera = false;
let isReadingFrame = false;
let selectedScoreCtx = null;
let audioCtx = null;
let rosterPage = 1;
let rosterPageSize = 10;
let recordPage = 1;
let recordPageSize = 10;

const scanFrameCanvas = document.createElement("canvas");

document.addEventListener("DOMContentLoaded", function () {
  initZXingEngine();
  initProjectOptions();
  bindWorkbenchEvents();
  $("envNotice").hidden = Boolean(
    window.isSecureContext && navigator.mediaDevices && navigator.mediaDevices.getUserMedia
  );
  restoreData();
  setMode(false);
});

/** 初始化 ZXing WASM 解码器（使用本地 JS 内联数据兼容 file://） */
function initZXingEngine() {
  if (!window.ZXingWASM || !window.ZXING_WASM_BASE64) return;
  const bin = atob(window.ZXING_WASM_BASE64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  window.ZXingWASM.prepareZXingModule({
    overrides: { wasmBinary: bytes }
  });
}

function initProjectOptions() {
  const select = $("sportSelect");
  for (let i = 0; i < window.CAMPUS_PROJECTS.length; i++) {
    select.add(new Option(window.CAMPUS_PROJECTS[i].name, String(i)));
  }
}

/* -------------------- 一、本地数据存储与恢复 -------------------- */

function scoreKey(no, pId) {
  return no + "#" + pId;
}

function getSortedResults() {
  return Array.from(results.values()).sort(function (a, b) {
    return b.t - a.t;
  });
}

function setFeedback(text, isWarn) {
  const bar = $("feedbackBar");
  bar.textContent = text;
  bar.classList.toggle("warn", Boolean(isWarn));
}

function markMemoryOnly() {
  $("storageBadge").textContent = "仅内存 · 请导出";
  $("storageBadge").className = "badge bad";
}

function saveData() {
  try {
    localStorage.setItem(
      STORAGE_KEYS.teacherData,
      JSON.stringify({
        people: Array.from(people.values()),
        scores: getSortedResults(),
        project: Number($("sportSelect").value)
      })
    );
    $("storageBadge").textContent = "已存本机";
    $("storageBadge").className = "badge ok";
  } catch (err) {
    markMemoryOnly();
  }
}

function restoreData() {
  people.clear();
  results.clear();
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.teacherData);
    if (!raw) {
      localStorage.setItem(STORAGE_KEYS.teacherData + ".test", "1");
      localStorage.removeItem(STORAGE_KEYS.teacherData + ".test");
      return;
    }
    const saved = JSON.parse(raw);
    if (Array.isArray(saved.people)) {
      saved.people.forEach(function (s) {
        if (s && validStudentNo(s.no) && validStudentName(s.name)) {
          people.set(s.no, { no: s.no, name: s.name, source: s.source || "本地记录" });
        }
      });
    }
    if (Array.isArray(saved.scores)) {
      saved.scores.forEach(function (r) {
        if (r && people.has(r.no) && window.CAMPUS_PROJECTS[r.p] && typeof r.display === "string") {
          results.set(scoreKey(r.no, r.p), r);
        }
      });
    }
    if (window.CAMPUS_PROJECTS[saved.project]) {
      $("sportSelect").value = String(saved.project);
    }
  } catch (err) {
    markMemoryOnly();
  }
}

function onDataChanged() {
  saveData();
  renderRoster();
  renderResults();
}

/* -------------------- 二、工作模式与界面渲染 -------------------- */

function renderPager(container, opts) {
  container.replaceChildren();
  if (!opts.total) {
    container.hidden = true;
    return;
  }
  const totalPages = Math.max(1, Math.ceil(opts.total / opts.pageSize));
  container.hidden = false;

  const info = makeEl(
    "span",
    "pager-info",
    "第 " + opts.page + " / " + totalPages + " 页 · 共 " + opts.total + " " + opts.unit
  );

  const controls = makeEl("div", "pager-controls");
  const prevBtn = makeEl("button", "btn btn-sm", "上一页");
  prevBtn.type = "button";
  prevBtn.disabled = opts.page <= 1;
  prevBtn.addEventListener("click", function () {
    if (opts.page > 1) opts.onPageChange(opts.page - 1);
  });

  const nextBtn = makeEl("button", "btn btn-sm", "下一页");
  nextBtn.type = "button";
  nextBtn.disabled = opts.page >= totalPages;
  nextBtn.addEventListener("click", function () {
    if (opts.page < totalPages) opts.onPageChange(opts.page + 1);
  });

  const sizeSel = makeEl("select", "pager-size");
  sizeSel.setAttribute("aria-label", "每页显示条数");
  [10, 20, 50].forEach(function (n) {
    const opt = new Option(n + " 条/页", String(n));
    if (n === opts.pageSize) opt.selected = true;
    sizeSel.add(opt);
  });
  sizeSel.addEventListener("change", function () {
    opts.onSizeChange(Number(sizeSel.value));
  });

  controls.appendChild(prevBtn);
  controls.appendChild(nextBtn);
  controls.appendChild(sizeSel);

  container.appendChild(info);
  container.appendChild(controls);
}

function setMode(isGrading) {
  grading = isGrading;
  epoch++;
  lastScanKey = null;
  emptyFrames = 0;
  rosterPage = 1;
  recordPage = 1;

  $("modeReg").setAttribute("aria-pressed", String(!isGrading));
  $("modeGrade").setAttribute("aria-pressed", String(isGrading));
  $("scanHeading").textContent = isGrading ? "扫码录成绩" : "扫码登记";
  $("sportRow").hidden = !isGrading;
  $("filterSelect").hidden = !isGrading;
  $("progressTrack").hidden = !isGrading;
  $("statsStrip").classList.toggle("is-reg", !isGrading);
  $("filterSelect").value = "all";
  $("searchInput").value = "";
  $("idleTitle").textContent = isGrading ? "单人扫码 · 自动匹配名单" : "连续扫码 · 支持多人同框";
  $("idleSub").textContent = isGrading
    ? "先选项目，每次出示一张已登记人员的体测码。"
    : "请将体测码完整放入画面，或点击下方「选择码图」。";
  $("modeHelp").textContent = isGrading
    ? "录分模式下默认遮蔽编号中间位；也可直接点名单右侧按钮录入或修改。"
    : "支持导入 JSON 或 CSV 名单（含“学号/编号”和“姓名”列即可），重复编号自动跳过。";

  setFeedback(
    isGrading ? "请选择当前项目，然后扫码或从名单录入成绩。" : "支持多图批量识别或连续扫码，重复编号自动跳过，同名冲突自动拦截。",
    false
  );
  renderRoster();
  renderResults();
}

function renderRoster() {
  const pId = Number($("sportSelect").value);
  const term = $("searchInput").value.trim().toLowerCase();
  const filterVal = $("filterSelect").value;
  const withScores = new Set(Array.from(results.values(), function (r) { return r.no; }));

  const listEl = $("rosterList");
  listEl.replaceChildren();

  let doneCount = 0;
  const reversed = Array.from(people.values()).reverse();
  const filtered = [];

  for (let i = 0; i < reversed.length; i++) {
    const s = reversed[i];
    const r = results.get(scoreKey(s.no, pId));
    if (r) doneCount++;

    if (term && (s.name + " " + s.no).toLowerCase().indexOf(term) === -1) continue;
    if (filterVal === "pending" && r) continue;
    if (filterVal === "finished" && !r) continue;
    filtered.push({ person: s, score: r });
  }

  const totalPages = Math.max(1, Math.ceil(filtered.length / rosterPageSize));
  if (rosterPage > totalPages) rosterPage = totalPages;
  if (rosterPage < 1) rosterPage = 1;

  const start = (rosterPage - 1) * rosterPageSize;
  const pageSlice = filtered.slice(start, start + rosterPageSize);

  for (let i = 0; i < pageSlice.length; i++) {
    const s = pageSlice[i].person;
    const r = pageSlice[i].score;

    const item = makeEl("div", "roster-item");
    const info = makeEl("div", "roster-info");
    info.appendChild(makeEl("strong", "", s.name));
    info.appendChild(makeEl("span", "", (grading ? maskStudentNo(s.no) : s.no) + " · " + s.source));
    item.appendChild(info);

    if (grading && r) {
      item.appendChild(makeEl("span", "roster-score", r.display));
    }

    const btn = makeEl("button", "btn btn-sm", grading ? (r ? "修改" : "录成绩") : "移出");
    btn.type = "button";
    btn.hidden = !grading && withScores.has(s.no);
    btn.addEventListener("click", function () {
      if (grading) {
        openScoreDialog(s, pId);
        return;
      }
      if (withScores.has(s.no)) {
        alert(s.name + " 已有成绩记录，请先删除对应成绩后再移出名单。");
        return;
      }
      if (confirm("确定将「" + s.name + " · " + s.no + "」移出本场名单吗？")) {
        stopCamera();
        people.delete(s.no);
        onDataChanged();
        showToast("已移出：" + s.name, "");
      }
    });
    item.appendChild(btn);
    listEl.appendChild(item);
  }

  if (!filtered.length) {
    const empty = makeEl("div", "empty-state");
    empty.appendChild(makeEl("strong", "", people.size ? "没有符合条件的人员" : "暂未登记人员"));
    empty.appendChild(makeEl("span", "", people.size ? "请调整搜索内容或筛选条件" : "可通过扫码、上传码图、导入名单或手动补录添加"));
    listEl.appendChild(empty);
  }

  renderPager($("rosterPager"), {
    page: rosterPage,
    pageSize: rosterPageSize,
    total: filtered.length,
    unit: "人",
    onPageChange: function (nextPage) {
      rosterPage = nextPage;
      renderRoster();
    },
    onSizeChange: function (nextSize) {
      rosterPageSize = nextSize;
      rosterPage = 1;
      renderRoster();
    }
  });

  const total = people.size;
  $("statAll").textContent = String(total);
  $("statTodo").textContent = String(total - doneCount);
  $("statDone").textContent = String(doneCount);
  $("exportRosterBtn").disabled = total === 0;
  $("progressFill").style.width = (total ? Math.round((doneCount / total) * 100) : 0) + "%";

  const rosterTab = document.querySelector('#teacherMobileTabs button[data-pane="roster"]');
  if (rosterTab) rosterTab.textContent = "名单 (" + total + ")";
}

function renderResults() {
  const showAll = $("recordFilter").value === "all";
  const currentProject = Number($("sportSelect").value);
  const allRows = getSortedResults();
  const displayRows = showAll
    ? allRows
    : allRows.filter(function (r) { return r.p === currentProject; });

  $("recordsSection").hidden = !grading && results.size === 0;
  $("exportCsvBtn").disabled = people.size === 0 && results.size === 0;
  $("recordCount").textContent = showAll
    ? allRows.length + " 条"
    : displayRows.length + " / " + allRows.length + " 条";

  const recordsTab = document.querySelector('#teacherMobileTabs button[data-pane="records"]');
  if (recordsTab) recordsTab.textContent = "记录 (" + allRows.length + ")";

  const tbody = $("resultsBody");
  tbody.replaceChildren();

  if (!displayRows.length) {
    const row = tbody.insertRow();
    const cell = row.insertCell();
    cell.colSpan = 5;
    cell.className = "text-center";
    cell.textContent = allRows.length ? "当前项目暂无成绩记录" : "保存成绩后将在此显示记录";
    renderPager($("recordsPager"), { total: 0 });
    return;
  }

  const totalPages = Math.max(1, Math.ceil(displayRows.length / recordPageSize));
  if (recordPage > totalPages) recordPage = totalPages;
  if (recordPage < 1) recordPage = 1;

  const start = (recordPage - 1) * recordPageSize;
  const pageRows = displayRows.slice(start, start + recordPageSize);

  for (let i = 0; i < pageRows.length; i++) {
    const r = pageRows[i];
    const stu = people.get(r.no);
    const project = window.CAMPUS_PROJECTS[r.p];
    const tr = tbody.insertRow();

    const timeTd = tr.insertCell();
    timeTd.className = "nowrap";
    timeTd.setAttribute("data-label", "时间");
    timeTd.textContent = formatTime(r.t);

    const stuTd = tr.insertCell();
    stuTd.className = "card-title-cell";
    stuTd.setAttribute("data-label", "人员");
    stuTd.textContent = (stu ? stu.name : "未知") + " " + maskStudentNo(r.no);

    const projTd = tr.insertCell();
    projTd.className = "nowrap";
    projTd.setAttribute("data-label", "项目");
    projTd.textContent = project.name;

    const scoreTd = tr.insertCell();
    scoreTd.className = "text-right score-val nowrap";
    scoreTd.setAttribute("data-label", "实测成绩");
    scoreTd.textContent = r.display;

    const actionTd = tr.insertCell();
    actionTd.className = "text-center";
    actionTd.setAttribute("data-label", "操作");
    actionTd.style.whiteSpace = "nowrap";

    const editBtn = makeEl("button", "btn btn-link btn-sm", "修改");
    editBtn.type = "button";
    editBtn.addEventListener("click", function () {
      if (stu) openScoreDialog(stu, r.p);
    });

    const delBtn = makeEl("button", "btn btn-link btn-sm", "删除");
    delBtn.type = "button";
    delBtn.style.color = "var(--danger)";
    delBtn.addEventListener("click", function () {
      const label = (stu ? stu.name : r.no) + " · " + project.name + "（" + r.display + "）";
      if (!confirm("确定删除该条成绩记录吗？\n" + label)) return;
      results.delete(scoreKey(r.no, r.p));
      onDataChanged();
      showToast("已删除：" + project.name, "");
    });

    actionTd.appendChild(editBtn);
    actionTd.appendChild(delBtn);
  }

  renderPager($("recordsPager"), {
    page: recordPage,
    pageSize: recordPageSize,
    total: displayRows.length,
    unit: "条",
    onPageChange: function (nextPage) {
      recordPage = nextPage;
      renderResults();
    },
    onSizeChange: function (nextSize) {
      recordPageSize = nextSize;
      recordPage = 1;
      renderResults();
    }
  });
}

/* -------------------- 三、声光反馈与扫码识别 -------------------- */

function playBeep(success) {
  if (!$("soundToggle").checked) return;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!audioCtx) audioCtx = new Ctx();
    if (audioCtx.state === "suspended") audioCtx.resume();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = "sine";
    osc.frequency.value = success ? 920 : 300;
    gain.gain.setValueAtTime(0.08, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + (success ? 0.12 : 0.22));
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + (success ? 0.12 : 0.22));
  } catch (err) {
    // 忽略音频策略拦截
  }
}

function flashViewer() {
  const viewer = $("viewer");
  viewer.classList.remove("flash");
  void viewer.offsetWidth;
  viewer.classList.add("flash");
}

function paintToCanvas(canvas, source, width, height, maxSide) {
  const factor = Math.min(1, maxSide / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(width * factor));
  canvas.height = Math.max(1, Math.round(height * factor));
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

function readQrCodes(imageData, tryInvert) {
  return window.ZXingWASM.readBarcodes(imageData, {
    formats: ["QRCode"],
    maxNumberOfSymbols: 0,
    tryHarder: true,
    tryRotate: true,
    tryInvert: Boolean(tryInvert)
  });
}

function createTotals() {
  return { added: 0, dup: 0, conflict: 0, other: 0, failed: 0, last: "" };
}

function drawQrBox(canvas, pos, isError) {
  if (!canvas || !pos) return;
  const ctx = canvas.getContext("2d");
  ctx.beginPath();
  const corners = [pos.topLeft, pos.topRight, pos.bottomRight, pos.bottomLeft];
  for (let i = 0; i < corners.length; i++) {
    ctx.lineTo(corners[i].x, corners[i].y);
  }
  ctx.closePath();
  ctx.strokeStyle = isError ? "#d9460e" : "#00b478";
  ctx.lineWidth = Math.max(3, canvas.width / 280);
  ctx.stroke();
}

function handleRegisterCodes(codes, t, canvas) {
  for (let i = 0; i < codes.length; i++) {
    const item = codes[i];
    const parsed = parseQrPayload(item.text);
    const prior = parsed ? people.get(parsed.no) : null;
    let isErr = false;

    if (!parsed) {
      t.other++;
      isErr = true;
    } else if (prior && prior.name !== parsed.name) {
      t.conflict++;
      isErr = true;
    } else if (prior) {
      t.dup++;
    } else {
      people.set(parsed.no, { no: parsed.no, name: parsed.name, source: "个人码" });
      t.added++;
      t.last = parsed.name + " " + maskStudentNo(parsed.no);
    }
    drawQrBox(canvas, item.position, isErr);
  }
}

function reportScanSummary(t) {
  const warnings = [];
  if (t.conflict) warnings.push(t.conflict + " 个同编号姓名冲突，已拦截");
  if (t.other) warnings.push(t.other + " 个非本系统二维码，已忽略");
  if (t.failed) warnings.push(t.failed + " 张图片处理失败");

  if (!(warnings.length + t.added + t.dup)) {
    setFeedback("未识别到二维码，请确保画面清晰、光线充足。", true);
    return;
  }
  const head = t.added === 1 ? "已登记 " + t.last : "新增 " + t.added + " 人";
  const parts = [head];
  if (t.dup) parts.push("重复 " + t.dup + " 个");
  setFeedback(parts.concat(warnings).join(" · "), warnings.length > 0);
}

function handleGradeScan(scanned, isLive) {
  if (!scanned.length) {
    if (isLive) {
      emptyFrames++;
      if (emptyFrames >= 3) lastScanKey = null;
    } else {
      setFeedback("未在图片中识别到二维码。", true);
    }
    return;
  }

  emptyFrames = 0;
  const validCodes = scanned.map(function (c) { return parseQrPayload(c.text); }).filter(Boolean);
  if (scanned.length !== 1 || validCodes.length !== 1) {
    playBeep(false);
    setFeedback("录成绩模式每次仅接受 1 张本系统个人体测码。", true);
    return;
  }

  const s = validCodes[0];
  const key = s.no + "|" + s.name;
  if (isLive && lastScanKey === key) return;
  lastScanKey = key;

  if ($("scoreDialog").open) return;
  const person = people.get(s.no);
  if (!person) {
    playBeep(false);
    setFeedback("编号 " + maskStudentNo(s.no) + " 尚未登记，请先登记或导入名单。", true);
    return;
  }
  if (person.name !== s.name) {
    playBeep(false);
    setFeedback("姓名与已登记编号不符，已拦截，请核对本人。", true);
    return;
  }

  const pId = Number($("sportSelect").value);
  const existing = results.get(scoreKey(s.no, pId));
  if (existing) {
    playBeep(false);
    setFeedback(s.name + " 本项目已录入 " + existing.display + "。修改请点击名单按钮。", true);
    return;
  }

  playBeep(true);
  flashViewer();
  openScoreDialog(person, pId);
}

async function openImageFile(file) {
  if (window.createImageBitmap) {
    try {
      return await createImageBitmap(file);
    } catch (err) {
      // 回退到 Image 标签解码
    }
  }
  const url = URL.createObjectURL(file);
  const img = new Image();
  try {
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function scanUploadedImages(files) {
  stopCamera();
  const sid = sessionId;
  const rev = epoch;
  const t = createTotals();

  if (grading && files.length !== 1) {
    setFeedback("录成绩模式下请一次选择 1 张码图。", true);
    return;
  }

  $("cameraBtn").disabled = true;
  $("uploadBtn").disabled = true;
  $("camBadge").textContent = "图片识别中";

  const previewCanvas = $("previewCanvas");
  for (let i = 0; i < files.length; i++) {
    let img = null;
    if (sessionId !== sid) return;
    setFeedback("正在识别第 " + (i + 1) + " / " + files.length + " 张图片…", false);
    try {
      img = await openImageFile(files[i]);
      if (sessionId !== sid) return;
      $("viewerIdle").hidden = true;
      previewCanvas.hidden = false;
      const decoded = await readQrCodes(paintToCanvas(previewCanvas, img, img.width, img.height, 3200), true);
      if (sessionId !== sid) return;
      if (rev !== epoch) continue;

      const beforeAdded = t.added;
      if (grading) handleGradeScan(decoded, false);
      else handleRegisterCodes(decoded, t, previewCanvas);
      if (t.added > beforeAdded) onDataChanged();
    } catch (err) {
      t.failed++;
    } finally {
      if (img && typeof img.close === "function") img.close();
    }
  }

  if (sessionId !== sid) return;
  $("cameraBtn").disabled = false;
  $("uploadBtn").disabled = false;
  $("camBadge").textContent = files.length > 1 ? "末张预览" : "图片预览";

  if (!grading) {
    if (t.added > 0) {
      playBeep(true);
      flashViewer();
    } else if (t.conflict > 0 || t.other > 0) {
      playBeep(false);
    }
  }
  if (t.failed || (!grading && rev === epoch)) {
    reportScanSummary(t);
  }
}

function stopCamera() {
  epoch++;
  lastScanKey = null;
  emptyFrames = 0;
  sessionId++;

  scanFrameCanvas.width = 1;
  scanFrameCanvas.height = 1;

  if (mediaStream) {
    mediaStream.getTracks().forEach(function (track) { track.stop(); });
    mediaStream = null;
  }

  const video = $("previewVideo");
  const canvas = $("previewCanvas");
  video.srcObject = null;
  video.hidden = true;
  canvas.hidden = true;
  canvas.width = 1;
  canvas.height = 1;

  $("viewerIdle").hidden = false;
  $("scanLine").hidden = true;
  $("switchCamBtn").hidden = true;
  $("cameraBtn").textContent = "开启摄像头";
  $("cameraBtn").disabled = false;
  $("uploadBtn").disabled = false;
  $("camBadge").textContent = "摄像头未开启";
  $("camBadge").className = "badge";
}

async function scanLoop(sid) {
  if (sid !== sessionId || !mediaStream) return;
  const video = $("previewVideo");

  if (!$("scoreDialog").open && video.readyState >= 2 && video.videoWidth && !isReadingFrame) {
    isReadingFrame = true;
    try {
      const rev = epoch;
      const scanned = await readQrCodes(
        paintToCanvas(scanFrameCanvas, video, video.videoWidth, video.videoHeight, 1600),
        false
      );
      if (sid !== sessionId) return;
      if (rev === epoch && grading) {
        handleGradeScan(scanned, true);
      } else if (rev === epoch && scanned.length && !$("scoreDialog").open) {
        const t = createTotals();
        handleRegisterCodes(scanned, t, null);
        if (t.added) {
          playBeep(true);
          flashViewer();
          onDataChanged();
        } else if (t.conflict) {
          playBeep(false);
        }
        if (t.added || t.conflict || t.other) reportScanSummary(t);
      }
    } catch (err) {
      if (sid === sessionId) {
        stopCamera();
        setFeedback("视频帧识别失败，请改用「选择码图」。", true);
      }
      return;
    } finally {
      isReadingFrame = false;
    }
  }

  if (sid === sessionId) {
    setTimeout(function () { scanLoop(sid); }, 120);
  }
}

async function startCamera() {
  stopCamera();
  const sid = sessionId;

  if (!window.isSecureContext) {
    setFeedback("当前环境非 HTTPS 或 localhost，浏览器禁止调用摄像头，请用「选择码图」。", true);
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    setFeedback("当前浏览器不支持摄像头接口，请用新版 Chrome/Edge 或选择码图。", true);
    return;
  }

  $("cameraBtn").textContent = "取消开启";
  $("camBadge").textContent = "等待授权";
  setFeedback("请在浏览器弹窗中允许使用摄像头。", false);

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: useFrontCamera ? "user" : "environment" },
        width: { ideal: 1920 },
        height: { ideal: 1080 }
      },
      audio: false
    });
    if (sid !== sessionId) {
      stream.getTracks().forEach(function (track) { track.stop(); });
      return;
    }

    mediaStream = stream;
    const video = $("previewVideo");
    video.muted = true;
    video.playsInline = true;
    video.hidden = false;
    video.srcObject = stream;
    $("viewerIdle").hidden = true;
    $("scanLine").hidden = false;

    stream.getVideoTracks()[0].addEventListener("ended", function () {
      if (sid === sessionId) {
        stopCamera();
        setFeedback("摄像头已断开，如需继续请重新开启。", true);
      }
    });

    await video.play();
    if (sid !== sessionId) return;

    $("camBadge").textContent = "连续扫描中";
    $("camBadge").className = "badge ok";
    $("cameraBtn").textContent = "停止扫描";

    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      $("switchCamBtn").hidden = devices.filter(function (d) { return d.kind === "videoinput"; }).length < 2;
    } catch (err) {
      $("switchCamBtn").hidden = false;
    }

    setFeedback(grading ? "请一次出示一张个人体测码。" : "可同时出示多个码，重复编号自动跳过。", false);
    scanLoop(sid);
  } catch (err) {
    if (sid === sessionId) {
      stopCamera();
      const msg =
        err.name === "NotAllowedError"
          ? "未获得摄像头权限，请在设置中允许或改用「选择码图」。"
          : err.name === "NotFoundError"
          ? "未检测到摄像头，请改用「选择码图」。"
          : "摄像头可能被占用，请关闭其他应用后重试。";
      setFeedback(msg, true);
    }
  }
}

/* -------------------- 四、人员导入导出（JSON / CSV） -------------------- */

/** 解析导入的人员名单（自动识别 JSON 与 CSV 格式） */
function parseImportedRoster(filename, text) {
  const lower = filename.toLowerCase();
  const trimmed = text.replace(/^\uFEFF/, "").trim();

  if (lower.endsWith(".json") || trimmed.startsWith("{")) {
    const obj = JSON.parse(trimmed);
    if (obj.version !== 1 || !Array.isArray(obj.students)) {
      throw new Error("JSON 须包含 version: 1 与 students 数组。");
    }
    return obj.students;
  }

  // CSV 模式：自动识别表头列（支持“学号/编号”与“姓名”任意顺序，也支持无表头两列）
  const rows = parseCsvRows(trimmed);
  if (!rows.length) throw new Error("CSV 文件为空。");

  let noIdx = 0;
  let nameIdx = 1;
  let startRow = 0;
  const header = rows[0];
  const foundNo = header.findIndex(function (h) { return /学号|编号|工号|no|id/i.test(h); });
  const foundName = header.findIndex(function (h) { return /姓名|名字|name/i.test(h); });

  if (foundNo !== -1 && foundName !== -1 && foundNo !== foundName) {
    noIdx = foundNo;
    nameIdx = foundName;
    startRow = 1;
  } else if (rows[0].length < 2) {
    throw new Error("CSV 每行至少需要包含“编号”和“姓名”两列。");
  }

  const list = [];
  for (let i = startRow; i < rows.length; i++) {
    const r = rows[i];
    if (r.length <= Math.max(noIdx, nameIdx)) continue;
    list.push({ no: r[noIdx], name: r[nameIdx] });
  }
  return list;
}

/* -------------------- 五、成绩弹窗、手动补录与事件绑定 -------------------- */

function openScoreDialog(person, pId) {
  epoch++;
  selectedScoreCtx = { no: person.no, name: person.name, p: pId };
  const project = window.CAMPUS_PROJECTS[pId];
  const existing = results.get(scoreKey(person.no, pId));

  $("scoreForm").reset();
  $("scoreError").textContent = "";
  $("scoreValue").classList.remove("is-invalid");
  $("scoreStudentName").textContent = person.name;
  $("scoreStudentNo").textContent = "完整编号：" + person.no + "（请当面核对）";
  $("scoreAction").textContent = (existing ? "修改成绩" : "录入成绩") + " · " + project.name;
  $("scoreLabel").textContent = "实测成绩（" + project.unit + "）";
  $("scoreValue").placeholder = "例如：" + project.sample;
  $("scoreHint").textContent =
    project.unit === "分秒"
      ? "请输入 1:00 至 59:59，秒数小于 60（兼容中文冒号）。"
      : "范围 " + project.min + " 至 " + project.max + " " + project.unit + "，" + (project.decimals > 0 ? "最多 1 位小数。" : "仅限整数。");
  $("scoreValue").value = existing ? existing.raw : "";

  $("scoreDialog").showModal();
  $("scoreValue").focus();
  $("scoreValue").select();
}

function bindWorkbenchEvents() {
  document.querySelectorAll("#teacherMobileTabs button").forEach(function (btn) {
    btn.addEventListener("click", function () {
      const pane = btn.getAttribute("data-pane");
      $("workbench").setAttribute("data-mobile-pane", pane);
      document.querySelectorAll("#teacherMobileTabs button").forEach(function (b) {
        b.setAttribute("aria-selected", String(b === btn));
      });
    });
  });

  $("modeReg").addEventListener("click", function () { setMode(false); });
  $("modeGrade").addEventListener("click", function () { setMode(true); });
  $("searchInput").addEventListener("input", function () {
    rosterPage = 1;
    renderRoster();
  });
  $("filterSelect").addEventListener("change", function () {
    rosterPage = 1;
    renderRoster();
  });
  $("recordFilter").addEventListener("change", function () {
    recordPage = 1;
    renderResults();
  });
  $("sportSelect").addEventListener("change", function () {
    epoch++;
    lastScanKey = null;
    rosterPage = 1;
    if ($("recordFilter").value === "current") recordPage = 1;
    saveData();
    renderRoster();
    renderResults();
    setFeedback("已切换项目：" + window.CAMPUS_PROJECTS[Number($("sportSelect").value)].name + "。", false);
  });

  $("cameraBtn").addEventListener("click", function () {
    if (mediaStream || $("cameraBtn").textContent === "取消开启") {
      stopCamera();
      setFeedback("扫描已停止，已保留当前名单与成绩。", false);
    } else {
      startCamera();
    }
  });
  $("switchCamBtn").addEventListener("click", function () {
    useFrontCamera = !useFrontCamera;
    startCamera();
  });
  $("uploadBtn").addEventListener("click", function () { $("fileInput").click(); });
  $("fileInput").addEventListener("change", function (e) {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (files.length) scanUploadedImages(files);
  });

  // 成绩录入弹窗
  $("scoreCancel").addEventListener("click", function () { $("scoreDialog").close(); });
  $("scoreCancel2").addEventListener("click", function () { $("scoreDialog").close(); });
  $("scoreForm").addEventListener("submit", function (e) {
    e.preventDefault();
    if (!$("scoreDialog").open || !selectedScoreCtx) return;

    const project = window.CAMPUS_PROJECTS[selectedScoreCtx.p];
    const parsed = parseProjectScore(project, $("scoreValue").value);
    if (!parsed.ok) {
      $("scoreValue").classList.add("is-invalid");
      $("scoreError").textContent = parsed.error;
      $("scoreValue").focus();
      return;
    }

    const key = scoreKey(selectedScoreCtx.no, selectedScoreCtx.p);
    const old = results.get(key);
    if (old && !confirm("确认将「" + selectedScoreCtx.name + " · " + project.name + "」的成绩由 " + old.display + " 修改为 " + parsed.display + " 吗？")) {
      return;
    }

    results.set(key, {
      no: selectedScoreCtx.no,
      p: selectedScoreCtx.p,
      display: parsed.display,
      raw: parsed.raw,
      t: Date.now()
    });
    const savedName = selectedScoreCtx.name;
    selectedScoreCtx = null;
    $("scoreDialog").close();
    onDataChanged();
    const tip = "已保存 · " + savedName + " · " + project.name + " " + parsed.display;
    setFeedback(tip, false);
    showToast(tip, "ok");
  });

  // 手动补录弹窗
  $("manualAddBtn").addEventListener("click", function () {
    $("manualForm").reset();
    ["errManualName", "errManualNo", "errManualNoConfirm"].forEach(function (id) { $(id).textContent = ""; });
    ["manualName", "manualNo", "manualNoConfirm"].forEach(function (id) { $(id).classList.remove("is-invalid"); });
    $("manualDialog").showModal();
    $("manualName").focus();
  });
  $("manualCancel").addEventListener("click", function () { $("manualDialog").close(); });
  $("manualCancel2").addEventListener("click", function () { $("manualDialog").close(); });
  $("manualForm").addEventListener("submit", function (e) {
    e.preventDefault();
    const name = $("manualName").value.trim();
    const no = $("manualNo").value.trim();
    const confirmNo = $("manualNoConfirm").value.trim();
    let ok = true;

    if (!name || !validStudentName(name)) {
      $("errManualName").textContent = "请输入有效姓名（1–30 位，以汉字或字母开头）。";
      $("manualName").classList.add("is-invalid");
      ok = false;
    } else {
      $("errManualName").textContent = "";
      $("manualName").classList.remove("is-invalid");
    }

    if (!no || !validStudentNo(no)) {
      $("errManualNo").textContent = "编号须为 3–24 位字母、数字，可含短横线或下划线。";
      $("manualNo").classList.add("is-invalid");
      ok = false;
    } else {
      $("errManualNo").textContent = "";
      $("manualNo").classList.remove("is-invalid");
    }

    if (confirmNo !== no) {
      $("errManualNoConfirm").textContent = "两次输入的编号不一致。";
      $("manualNoConfirm").classList.add("is-invalid");
      ok = false;
    } else {
      $("errManualNoConfirm").textContent = "";
      $("manualNoConfirm").classList.remove("is-invalid");
    }

    if (!ok) return;

    const prior = people.get(no);
    if (prior && prior.name !== name) {
      $("errManualNo").textContent = "该编号已登记为「" + prior.name + "」，姓名冲突，请核对。";
      $("manualNo").classList.add("is-invalid");
      return;
    }
    if (prior) {
      $("errManualNo").textContent = "该编号已在名单中，无需重复补录。";
      return;
    }

    people.set(no, { no: no, name: name, source: "手动补录" });
    $("manualDialog").close();
    onDataChanged();
    setFeedback("已手动补录：" + name + " " + maskStudentNo(no), false);
    showToast("补录成功：" + name, "ok");
  });

  // 人员导入（JSON / CSV）
  $("importBtn").addEventListener("click", function () { $("importInput").click(); });
  $("importInput").addEventListener("change", async function (e) {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    stopCamera();
    try {
      if (file.size > 3000000) throw new Error("文件超过 3MB 上限。");
      const list = parseImportedRoster(file.name, await file.text());
      const incoming = new Map();
      let dup = 0;

      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        const no = s && typeof s.no === "string" ? s.no.trim() : "";
        const name = s && typeof s.name === "string" ? s.name.trim() : "";
        if (!validStudentNo(no) || !validStudentName(name)) {
          throw new Error("第 " + (i + 1) + " 条记录格式无效（请检查编号与姓名）。");
        }
        const prior = people.get(no) || incoming.get(no);
        if (prior && prior.name !== name) {
          setFeedback("导入已取消：编号 " + no + " 存在姓名冲突（" + prior.name + " / " + name + "）。", true);
          showToast("姓名冲突，已取消导入。", "warn");
          return;
        }
        if (prior) dup++;
        else incoming.set(no, { no: no, name: name, source: "名单导入" });
      }

      incoming.forEach(function (v, k) { people.set(k, v); });
      onDataChanged();
      const msg = "导入完成，新增 " + incoming.size + " 人" + (dup ? "，跳过重复 " + dup + " 条。" : "。");
      setFeedback(msg, false);
      showToast("导入新增 " + incoming.size + " 人。", "ok");
    } catch (err) {
      setFeedback("导入失败：" + (err && err.message ? err.message : "请选择正确的 JSON 或 CSV 名单文件。"), true);
    }
  });

  // 人员导出弹窗（CSV / JSON）
  $("exportRosterBtn").addEventListener("click", function () {
    $("exportRosterCount").textContent = String(people.size);
    $("rosterExportDialog").showModal();
  });
  $("exportRosterCancel").addEventListener("click", function () {
    $("rosterExportDialog").close();
  });
  $("exportRosterCsv").addEventListener("click", function () {
    const rows = [["学号", "姓名", "登记方式"]];
    people.forEach(function (s) {
      rows.push([s.no, s.name, s.source]);
    });
    downloadBlob(
      new Blob([buildCsv(rows)], { type: "text/csv;charset=utf-8" }),
      "体测名单-" + formatDate(Date.now()) + ".csv"
    );
    $("rosterExportDialog").close();
    showToast("人员名单 CSV 已导出。", "ok");
  });
  $("exportRosterJson").addEventListener("click", function () {
    const payload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      students: Array.from(people.values()).map(function (s) {
        return { no: s.no, name: s.name };
      })
    };
    downloadBlob(
      new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" }),
      "体测名单-" + formatDate(Date.now()) + ".json"
    );
    $("rosterExportDialog").close();
    showToast("人员名单 JSON 已导出。", "ok");
  });

  // 成绩导出配置弹窗（汇总宽表 / 明细表 + 项目范围 + Excel 防吞零）
  function getExportFormat() {
    const checked = document.querySelector('input[name="exportFormat"]:checked');
    return checked ? checked.value : "summary";
  }

  function syncScoreExportScopes(prefer) {
    const fmt = getExportFormat();
    const sel = $("scoreExportScope");
    sel.replaceChildren();
    if (fmt === "summary") {
      sel.add(new Option("本场已测项目列（推荐，避免空列）", "used"));
      sel.add(new Option("仅当前项目（" + window.CAMPUS_PROJECTS[Number($("sportSelect").value)].name + "）", "current"));
      sel.add(new Option("全部 11 个项目", "all"));
      sel.value = prefer && ["used", "current", "all"].indexOf(prefer) !== -1 ? prefer : "used";
    } else {
      sel.add(new Option("全部项目记录", "all"));
      sel.add(new Option("仅当前项目记录（" + window.CAMPUS_PROJECTS[Number($("sportSelect").value)].name + "）", "current"));
      sel.value = prefer === "current" ? "current" : "all";
    }
    updateScoreExportPreview();
  }

  function getUsedProjects() {
    const usedIds = new Set();
    results.forEach(function (r) { usedIds.add(r.p); });
    const list = window.CAMPUS_PROJECTS.filter(function (p) { return usedIds.has(p.id); });
    if (!list.length) return [window.CAMPUS_PROJECTS[Number($("sportSelect").value)]];
    return list;
  }

  function buildScoreExportPayload() {
    const fmt = getExportFormat();
    const scope = $("scoreExportScope").value;
    const excelSafe = $("scoreExportExcelSafe").checked;
    const currentId = Number($("sportSelect").value);
    const stamp = formatTimestampCompact(Date.now());

    if (fmt === "summary") {
      const targetProjects =
        scope === "all"
          ? window.CAMPUS_PROJECTS
          : scope === "current"
          ? [window.CAMPUS_PROJECTS[currentId]]
          : getUsedProjects();

      const header = ["学号", "姓名"];
      targetProjects.forEach(function (p) {
        if (p.unit === "分秒") {
          header.push(p.name);
          header.push(p.name + "(秒)");
        } else {
          header.push(p.name + "(" + p.unit + ")");
        }
      });
      header.push("已测项数", "未测项目");

      const sortedPeople = Array.from(people.values()).sort(function (a, b) {
        return a.no.localeCompare(b.no, undefined, { numeric: true });
      });

      const rows = [header];
      sortedPeople.forEach(function (s) {
        const line = [formatCsvTextCell(s.no, excelSafe), s.name];
        let tested = 0;
        const missing = [];
        targetProjects.forEach(function (p) {
          const r = results.get(scoreKey(s.no, p.id));
          if (p.unit === "分秒") {
            if (r) {
              const sec = rawClockToSeconds(r.raw);
              line.push(formatCsvTextCell(formatClock(sec), excelSafe));
              line.push(sec);
              tested++;
            } else {
              line.push("", "");
              missing.push(p.name);
            }
          } else {
            if (r) {
              line.push(r.raw);
              tested++;
            } else {
              line.push("");
              missing.push(p.name);
            }
          }
        });
        line.push(tested, missing.join("、"));
        rows.push(line);
      });

      const filename = "体测汇总-" + sortedPeople.length + "人-" + stamp + ".csv";
      const preview =
        "汇总表：" + sortedPeople.length + " 人 × " + targetProjects.length +
        " 个项目列（含已测项数与未测项目）｜文件：" + filename;
      return { rows: rows, filename: filename, preview: preview, count: sortedPeople.length };
    }

    const allSorted = getSortedResults();
    const list =
      scope === "current"
        ? allSorted.filter(function (r) { return r.p === currentId; })
        : allSorted;

    const rows = [["本地时间", "学号", "姓名", "项目", "实测值", "单位", "换算秒数", "登记方式"]];
    list.forEach(function (r) {
      const s = people.get(r.no);
      const p = window.CAMPUS_PROJECTS[r.p];
      let valCell = r.raw;
      let secCell = "";
      if (p.unit === "分秒") {
        const sec = rawClockToSeconds(r.raw);
        valCell = formatCsvTextCell(formatClock(sec), excelSafe);
        secCell = sec;
      }
      rows.push([
        formatDate(r.t) + " " + formatTime(r.t),
        formatCsvTextCell(r.no, excelSafe),
        s ? s.name : "",
        p.name,
        valCell,
        p.unit,
        secCell,
        s ? s.source : ""
      ]);
    });

    const filename = "体测明细-" + list.length + "条-" + stamp + ".csv";
    const preview = "明细表：" + list.length + " 条记录（含换算秒数列）｜文件：" + filename;
    return { rows: rows, filename: filename, preview: preview, count: list.length };
  }

  function updateScoreExportPreview() {
    const info = buildScoreExportPayload();
    $("scoreExportPreview").textContent = info.preview;
  }

  $("exportCsvBtn").addEventListener("click", function () {
    const prefer = $("recordFilter").value === "current" ? "current" : undefined;
    syncScoreExportScopes(prefer);
    $("scoreExportDialog").showModal();
  });
  document.querySelectorAll('input[name="exportFormat"]').forEach(function (radio) {
    radio.addEventListener("change", function () {
      syncScoreExportScopes($("recordFilter").value === "current" ? "current" : undefined);
    });
  });
  $("scoreExportScope").addEventListener("change", updateScoreExportPreview);
  $("scoreExportExcelSafe").addEventListener("change", updateScoreExportPreview);
  $("scoreExportCancel").addEventListener("click", function () { $("scoreExportDialog").close(); });
  $("scoreExportCancel2").addEventListener("click", function () { $("scoreExportDialog").close(); });
  $("scoreExportForm").addEventListener("submit", function (e) {
    e.preventDefault();
    const payload = buildScoreExportPayload();
    if (!payload.count) {
      showToast("当前筛选范围内暂无可导出的数据。", "warn");
      return;
    }
    downloadBlob(
      new Blob([buildCsv(payload.rows)], { type: "text/csv;charset=utf-8" }),
      payload.filename
    );
    $("scoreExportDialog").close();
    showToast("已导出：" + payload.filename, "ok");
  });

  // 清空本场
  $("clearBtn").addEventListener("click", function () {
    if (!people.size && !results.size) {
      showToast("当前暂无可清空的数据。", "");
      return;
    }
    if (!confirm("确定清空本场 " + people.size + " 名人员及 " + results.size + " 条成绩吗？建议先导出备份，清空后无法恢复。")) return;
    stopCamera();
    people.clear();
    results.clear();
    rosterPage = 1;
    recordPage = 1;
    $("searchInput").value = "";
    $("filterSelect").value = "all";
    onDataChanged();
    setFeedback("本场名单与成绩已清空。", false);
    showToast("已清空本场记录。", "");
  });

  window.addEventListener("pagehide", stopCamera);
  document.addEventListener("visibilitychange", function () {
    if (document.hidden && (mediaStream || $("cameraBtn").textContent === "取消开启")) {
      stopCamera();
      setFeedback("页面切至后台，已自动停止摄像头。", false);
    }
  });
}
