/* ==========================================================================
   体测码生成页逻辑：必填/长度/格式/一致性校验、Canvas 二维码绘制与本机恢复
   ========================================================================== */

document.addEventListener("DOMContentLoaded", function () {
  bindMobileTabs();
  bindValidationEvents();
  restoreStudentRecord();
});

function setStudentMobileView(view) {
  const layout = $("studentLayout");
  if (layout) layout.setAttribute("data-mobile-view", view);
  document.querySelectorAll("#stuMobileTabs button").forEach(function (btn) {
    btn.setAttribute("aria-selected", String(btn.getAttribute("data-view") === view));
  });
}

function bindMobileTabs() {
  document.querySelectorAll("#stuMobileTabs button").forEach(function (btn) {
    btn.addEventListener("click", function () {
      setStudentMobileView(btn.getAttribute("data-view"));
    });
  });
}

function setFieldState(inputId, errorId, message) {
  const input = $(inputId);
  const err = $(errorId);
  if (message) {
    input.classList.add("is-invalid");
    input.classList.remove("is-valid");
    input.setAttribute("aria-invalid", "true");
    err.textContent = message;
    return false;
  }
  input.classList.remove("is-invalid");
  if (input.value.trim()) input.classList.add("is-valid");
  else input.classList.remove("is-valid");
  input.removeAttribute("aria-invalid");
  err.textContent = "";
  return true;
}

function validateName() {
  const val = $("stuName").value.trim();
  if (!val) return setFieldState("stuName", "errName", "姓名为必填项，请输入姓名。");
  if (val.length > 30) return setFieldState("stuName", "errName", "姓名长度不能超过 30 个字符。");
  if (!validStudentName(val)) {
    return setFieldState("stuName", "errName", "格式不正确，请以汉字或字母开头，勿含数字或特殊符号。");
  }
  return setFieldState("stuName", "errName", "");
}

function validateNo() {
  const val = $("stuNo").value.trim();
  if (!val) return setFieldState("stuNo", "errNo", "学号/编号为必填项。");
  if (val.length < 3 || val.length > 24) {
    return setFieldState("stuNo", "errNo", "编号长度须在 3–24 位之间。");
  }
  if (!validStudentNo(val)) {
    return setFieldState("stuNo", "errNo", "仅支持字母、数字、短横线与下划线，且须以字母或数字开头。");
  }
  return setFieldState("stuNo", "errNo", "");
}

function validateNoConfirm() {
  const no = $("stuNo").value.trim();
  const confirmVal = $("stuNoConfirm").value.trim();
  if (!confirmVal) return setFieldState("stuNoConfirm", "errNoConfirm", "请再次输入编号以确认一致。");
  if (confirmVal !== no) return setFieldState("stuNoConfirm", "errNoConfirm", "两次输入的编号不一致，请核对。");
  return setFieldState("stuNoConfirm", "errNoConfirm", "");
}

function bindValidationEvents() {
  $("stuName").addEventListener("input", validateName);
  $("stuNo").addEventListener("input", function () {
    validateNo();
    if ($("stuNoConfirm").value.trim()) validateNoConfirm();
  });
  $("stuNoConfirm").addEventListener("input", validateNoConfirm);

  $("studentForm").addEventListener("submit", function (e) {
    e.preventDefault();
    const ok = [validateName(), validateNo(), validateNoConfirm()].every(Boolean);
    if (!ok) {
      const firstInvalid = document.querySelector("#studentForm .is-invalid");
      if (firstInvalid) firstInvalid.focus();
      showToast("请先修正红色提示项。", "warn");
      return;
    }

    const student = {
      name: $("stuName").value.trim(),
      no: $("stuNo").value.trim()
    };

    renderQrCard(student);
    try {
      localStorage.setItem(STORAGE_KEYS.student, JSON.stringify(student));
      $("stuStorageBadge").textContent = "已存本机";
      $("stuStorageBadge").className = "badge ok";
      showToast("体测码已生成并保存到本机。", "ok");
    } catch (err) {
      $("stuStorageBadge").textContent = "仅当前页有效";
      $("stuStorageBadge").className = "badge warn";
      showToast("已生成，请及时保存二维码图片。", "warn");
    }
  });

  $("printQr").addEventListener("click", function () {
    window.print();
  });

  $("editQr").addEventListener("click", function () {
    setStudentMobileView("form");
    $("stuName").focus();
  });

  $("clearStu").addEventListener("click", function () {
    if (!confirm("确定清除本机保存的体测码吗？（已下载的图片不受影响）")) return;
    try {
      localStorage.removeItem(STORAGE_KEYS.student);
    } catch (err) {
      // 忽略
    }
    $("studentForm").reset();
    ["stuName", "stuNo", "stuNoConfirm"].forEach(function (id) {
      $(id).classList.remove("is-valid", "is-invalid");
      $(id).removeAttribute("aria-invalid");
    });
    ["errName", "errNo", "errNoConfirm"].forEach(function (id) {
      $(id).textContent = "";
    });
    $("qrResult").hidden = true;
    $("qrPlaceholder").hidden = false;
    setStudentMobileView("form");
    $("stuStorageBadge").textContent = "本地离线生成";
    showToast("已清除本机记录。", "");
  });
}

function drawQrCanvas(canvas, student) {
  const width = canvas.width;
  const height = canvas.height;
  const qrSize = width;
  const ctx = canvas.getContext("2d");

  const qr = qrcode(0, "M");
  qr.addData(encodeQrPayload(student.no, student.name), "Byte");
  qr.make();

  const count = qr.getModuleCount();
  const step = Math.floor(qrSize / (count + 8));
  const pad = Math.floor((qrSize - count * step) / 2);

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);

  ctx.fillStyle = "#081b26";
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (qr.isDark(r, c)) {
        ctx.fillRect(pad + c * step, pad + r * step, step, step);
      }
    }
  }

  ctx.strokeStyle = "#dce6ea";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(64, qrSize - 6);
  ctx.lineTo(width - 64, qrSize - 6);
  ctx.stroke();

  ctx.fillStyle = "#172f3d";
  ctx.font = '700 34px "Microsoft YaHei", system-ui, sans-serif';
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(student.name + " · " + student.no, width / 2, qrSize + (height - qrSize) / 2 - 4, width - 80);
}

function renderQrCard(student) {
  const canvas = $("qrCanvas");
  drawQrCanvas(canvas, student);

  $("previewName").textContent = student.name;
  $("previewNo").textContent = "编号：" + student.no;

  const safeFilename = ("体测码-" + student.name + "-" + student.no + ".png").replace(/[\\/:*?"<>|]/g, "_");
  $("downloadQr").href = canvas.toDataURL("image/png");
  $("downloadQr").download = safeFilename;

  $("qrPlaceholder").hidden = true;
  $("qrResult").hidden = false;
  setStudentMobileView("qr");
}

function restoreStudentRecord() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.student) || "null");
    if (!saved || !validStudentNo(saved.no) || !validStudentName(saved.name)) return;

    $("stuName").value = saved.name;
    $("stuNo").value = saved.no;
    $("stuNoConfirm").value = saved.no;
    renderQrCard(saved);
    $("stuStorageBadge").textContent = "已从本机恢复";
  } catch (err) {
    // 忽略
  }
}
