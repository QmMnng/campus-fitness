/* ==========================================================================
   公共工具函数库（DOM、校验、脱敏、二维码协议、成绩解析、CSV、Toast、导航）
   ========================================================================== */

const STORAGE_KEYS = {
  student: "campus.qr.student.v1",
  teacherData: "campus.qr.teacher.v1"
};

function $(id) {
  return document.getElementById(id);
}

/** 安全创建 DOM 节点，统一使用 textContent 防止 XSS */
function makeEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}

/** 校验学号/编号：3–24 位字母、数字，中间或末尾可含短横线与下划线 */
function validStudentNo(no) {
  return typeof no === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{2,23}$/.test(no);
}

/** 校验姓名：1–30 位字符，以汉字或字母开头 */
function validStudentName(name) {
  return (
    typeof name === "string" &&
    name === name.trim() &&
    /^[\p{L}][\p{L}\p{M} ·.'-]{0,29}$/u.test(name)
  );
}

/** 学号脱敏显示（录分模式保护隐私） */
function maskStudentNo(no) {
  if (!no) return "";
  if (no.length <= 4) return "••" + no.slice(-2);
  return "••••" + no.slice(-4);
}

/** 个人体测码编码协议：FIT1|学号|Base64(UTF-8姓名) */
function encodeQrPayload(no, name) {
  const bytes = new TextEncoder().encode(name);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return "FIT1|" + no + "|" + btoa(bin);
}

/** 解析并严格校验个人体测码内容 */
function parseQrPayload(text) {
  if (typeof text !== "string" || text.length > 220) return null;
  const parts = text.split("|");
  if (parts.length !== 3 || parts[0] !== "FIT1" || !parts[2]) return null;
  const no = parts[1];
  const raw = parts[2];
  try {
    const bin = atob(raw);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    const name = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (validStudentNo(no) && validStudentName(name) && encodeQrPayload(no, name) === text) {
      return { no: no, name: name };
    }
  } catch (err) {
    return null;
  }
  return null;
}

/** 将总秒数格式化为 “X分XX秒” */
function formatSeconds(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m + "分" + String(s).padStart(2, "0") + "秒";
}

/** 将总秒数格式化为标准等宽分秒 “MM:SS”（用于 CSV 导出排序） */
function formatClock(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
}

/** 将 “m:ss” 原始字符串换算为整数秒 */
function rawClockToSeconds(raw) {
  const parts = String(raw || "").split(":");
  if (parts.length !== 2) return "";
  const m = Number(parts[0]);
  const s = Number(parts[1]);
  if (!Number.isFinite(m) || !Number.isFinite(s)) return "";
  return m * 60 + s;
}

/** 生成用于文件名的紧凑时间戳 YYYYMMDD-HHMM */
function formatTimestampCompact(ts) {
  const d = new Date(ts);
  return (
    d.getFullYear() +
    String(d.getMonth() + 1).padStart(2, "0") +
    String(d.getDate()).padStart(2, "0") +
    "-" +
    String(d.getHours()).padStart(2, "0") +
    String(d.getMinutes()).padStart(2, "0")
  );
}

/** 可选保护 Excel 双击直开时被吞前导零或误转时间的文本字段 */
function formatCsvTextCell(value, excelSafe) {
  const s = String(value);
  if (!excelSafe || !s) return s;
  return '="' + s.replaceAll('"', '""') + '"';
}

/** 解析并校验单项成绩输入（兼容中文冒号、全角负号、短破折号） */
function parseProjectScore(project, inputText) {
  let raw = String(inputText || "")
    .trim()
    .replace("：", ":")
    .replace(/[\u2212\uFF0D\u2013\u2014]/g, "-");

  if (!raw) {
    return { ok: false, error: "请先输入实测成绩。" };
  }

  let num = NaN;
  let display = "";

  if (project.unit === "分秒") {
    if (!/^\d{1,2}:[0-5]\d$/.test(raw)) {
      return {
        ok: false,
        error: "时间格式应为“分:秒”（如 " + project.sample + "），秒数须在 00–59 之间。"
      };
    }
    const parts = raw.split(":");
    num = Number(parts[0]) * 60 + Number(parts[1]);
    display = formatSeconds(num);
  } else {
    const pattern = project.decimals > 0 ? /^-?\d+(\.\d)?$/ : /^-?\d+$/;
    if (!pattern.test(raw)) {
      return {
        ok: false,
        error: project.decimals > 0 ? "请输入数字，最多保留 1 位小数。" : "本项目仅允许输入整数。"
      };
    }
    if (project.min >= 0 && raw.startsWith("-")) {
      return { ok: false, error: "本项目成绩不能为负数。" };
    }
    num = Number(raw);
    if (Object.is(num, -0)) {
      num = 0;
      raw = "0";
    }
    display = num.toFixed(project.decimals) + " " + project.unit;
  }

  if (!Number.isFinite(num) || num < project.min || num > project.max) {
    const rangeText =
      project.unit === "分秒"
        ? "1:00 至 59:59"
        : project.min + " 至 " + project.max + " " + project.unit;
    return { ok: false, error: "成绩超出合理范围（" + rangeText + "），请核对后重输。" };
  }

  return { ok: true, value: num, raw: raw, display: display };
}

/** 格式化日期与时间 */
function formatTime(ts) {
  return new Date(ts).toTimeString().slice(0, 8);
}

function formatDate(ts) {
  const d = new Date(ts);
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}

/** 将二维数组编码为带 UTF-8 BOM 的 CSV 文本 */
function buildCsv(rows) {
  return (
    "\uFEFF" +
    rows
      .map(function (row) {
        return row
          .map(function (cell) {
            return '"' + String(cell).replaceAll('"', '""') + '"';
          })
          .join(",");
      })
      .join("\r\n")
  );
}

/** 解析单行或全部 CSV 文本（兼容引号包裹、逗号与 CRLF） */
function parseCsvRows(text) {
  const clean = text.replace(/^\uFEFF/, "");
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field.trim());
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && clean[i + 1] === "\n") i++;
      row.push(field.trim());
      field = "";
      if (row.some(function (cell) { return cell !== ""; })) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some(function (cell) { return cell !== ""; })) rows.push(row);
  return rows;
}

/** 触发文件下载 */
function downloadBlob(blob, filename) {
  const link = makeEl("a");
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(function () {
    URL.revokeObjectURL(link.href);
  }, 30000);
}

/** 轻提示 Toast（最多同时保留 2 条，避免堆叠遮挡） */
function showToast(message, type) {
  let box = document.querySelector(".toast-container");
  if (!box) {
    box = makeEl("div", "toast-container");
    box.setAttribute("aria-live", "polite");
    document.body.appendChild(box);
  }
  while (box.children.length >= 2) {
    box.firstChild.remove();
  }
  const item = makeEl("div", "toast " + (type || ""), message);
  box.appendChild(item);
  setTimeout(function () {
    item.remove();
  }, 2400);
}

/** 公共初始化：折叠说明自适应 + 移动端底部 3 格导航栏 + 回到顶部 */
document.addEventListener("DOMContentLoaded", function () {
  const isDesktop = window.innerWidth > 640;
  document.querySelectorAll("details.fold-card").forEach(function (d) {
    d.open = isDesktop;
  });

  if (!document.querySelector(".bottom-nav")) {
    const path = location.pathname.toLowerCase();
    const current = path.endsWith("student.html")
      ? "student"
      : path.endsWith("teacher.html")
      ? "teacher"
      : "home";
    const items = [
      { id: "home", href: "./index.html", label: "首页", icon: "M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5.5v-6.5h-5V21H4a1 1 0 0 1-1-1z" },
      { id: "student", href: "./student.html", label: "体测码", icon: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h3v3h3v3M14 20h2M20 14v1" },
      { id: "teacher", href: "./teacher.html", label: "登记与录入", icon: "M4 7h4l2-2h4l2 2h4v12H4zM12 16a3 3 0 1 0 0-6 3 3 0 0 0 0 6z" }
    ];
    const nav = makeEl("nav", "bottom-nav");
    nav.setAttribute("aria-label", "移动端底部导航");
    items.forEach(function (it) {
      const a = makeEl("a", "");
      a.href = it.href;
      if (it.id === current) a.setAttribute("aria-current", "page");
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("aria-hidden", "true");
      const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
      p.setAttribute("d", it.icon);
      svg.appendChild(p);
      a.appendChild(svg);
      a.appendChild(makeEl("span", "", it.label));
      nav.appendChild(a);
    });
    document.body.appendChild(nav);
  }

  const backTop = makeEl("button", "back-top", "↑");
  backTop.type = "button";
  backTop.hidden = true;
  backTop.title = "回到顶部";
  backTop.setAttribute("aria-label", "回到顶部");
  backTop.addEventListener("click", function () {
    window.scrollTo({ top: 0, behavior: "smooth" });
  });
  document.body.appendChild(backTop);

  window.addEventListener("scroll", function () {
    backTop.hidden = window.scrollY < 260;
  });
});
