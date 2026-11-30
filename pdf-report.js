/**
 * E.V.A — Pure JavaScript PDF Report Generator (zero dependencies)
 * Builds valid PDF 1.4 documents with headers, tables, text, and multi-page support.
 */
class EvaPdfBuilder {
  constructor() {
    this.objects = [];
    this.pages = [];
    this.fonts = {};
    this.currentPage = null;
    this.pageWidth = 595.28; // A4
    this.pageHeight = 841.89;
    this.margin = 50;
    this.cursorY = this.pageHeight - this.margin;
    this.lineHeight = 16;
    this.fontSize = 10;

    this._addFont("Helvetica", "F1");
    this._addFont("Helvetica-Bold", "F2");
    this._addFont("Courier", "F3");
    this._startPage();
  }

  _addFont(baseName, alias) {
    const id = this.objects.length + 1;
    this.objects.push({
      id,
      content: `<< /Type /Font /Subtype /Type1 /BaseFont /${baseName} /Encoding /WinAnsiEncoding >>`
    });
    this.fonts[alias] = id;
  }

  _startPage() {
    this.currentPage = { streams: [] };
    this.pages.push(this.currentPage);
    this.cursorY = this.pageHeight - this.margin;
  }

  _ensureSpace(needed) {
    if (this.cursorY - needed < this.margin + 20) {
      this._startPage();
    }
  }

  _escPdf(str) {
    return String(str)
      .replace(/\\/g, "\\\\")
      .replace(/\(/g, "\\(")
      .replace(/\)/g, "\\)")
      .replace(/[\r\n]/g, " ");
  }

  _pushStream(s) {
    this.currentPage.streams.push(s);
  }

  setColor(r, g, b) {
    this._pushStream(`${(r / 255).toFixed(3)} ${(g / 255).toFixed(3)} ${(b / 255).toFixed(3)} rg`);
  }

  setStrokeColor(r, g, b) {
    this._pushStream(`${(r / 255).toFixed(3)} ${(g / 255).toFixed(3)} ${(b / 255).toFixed(3)} RG`);
  }

  drawRect(x, y, w, h, fill = true) {
    this._pushStream(`${x} ${y} ${w} ${h} re ${fill ? "f" : "S"}`);
  }

  drawLine(x1, y1, x2, y2) {
    this._pushStream(`${x1} ${y1} m ${x2} ${y2} l S`);
  }

  addTitle(text) {
    this._ensureSpace(45);
    // Dark header bar
    this.setColor(0, 40, 80);
    this.drawRect(this.margin - 5, this.cursorY - 5, this.pageWidth - 2 * this.margin + 10, 30, true);
    // Title text
    this._pushStream(`BT /F2 16 Tf 1 1 1 rg ${this.margin + 6} ${this.cursorY + 2} Td (${this._escPdf(text)}) Tj ET`);
    this.cursorY -= 42;
  }

  addSubtitle(text) {
    this._ensureSpace(30);
    this.setColor(0, 80, 140);
    this.drawRect(this.margin, this.cursorY - 2, this.pageWidth - 2 * this.margin, 22, true);
    this._pushStream(`BT /F2 11 Tf 1 1 1 rg ${this.margin + 5} ${this.cursorY + 2} Td (${this._escPdf(text)}) Tj ET`);
    this.cursorY -= 32;
  }

  addText(text, { bold = false, size = 10, color = [30, 30, 30], indent = 0 } = {}) {
    this._ensureSpace(size + 6);
    const font = bold ? "F2" : "F1";
    const r = (color[0] / 255).toFixed(3);
    const g = (color[1] / 255).toFixed(3);
    const b = (color[2] / 255).toFixed(3);
    this._pushStream(`BT /${font} ${size} Tf ${r} ${g} ${b} rg ${this.margin + indent} ${this.cursorY} Td (${this._escPdf(text)}) Tj ET`);
    this.cursorY -= size + 6;
  }

  addKeyValue(key, value) {
    this._ensureSpace(18);
    const y = this.cursorY;
    this._pushStream(`BT /F2 10 Tf 0.15 0.15 0.15 rg ${this.margin} ${y} Td (${this._escPdf(key + ":")}) Tj ET`);
    this._pushStream(`BT /F1 10 Tf 0.1 0.1 0.1 rg ${this.margin + 180} ${y} Td (${this._escPdf(value)}) Tj ET`);
    this.cursorY -= 18;
  }

  addSpacer(h = 12) {
    this.cursorY -= h;
    if (this.cursorY < this.margin) this._startPage();
  }

  addDivider() {
    this._ensureSpace(12);
    this.setStrokeColor(180, 195, 215);
    this._pushStream("0.5 w");
    this.drawLine(this.margin, this.cursorY, this.pageWidth - this.margin, this.cursorY);
    this.cursorY -= 12;
  }

  addTable(headers, rows) {
    const colCount = headers.length;
    const tableWidth = this.pageWidth - 2 * this.margin;
    const colW = tableWidth / colCount;
    const rowH = 20;

    // Header row
    this._ensureSpace(rowH + 6);
    this.setColor(10, 50, 95);
    this.drawRect(this.margin, this.cursorY - 4, tableWidth, rowH, true);
    for (let c = 0; c < colCount; c++) {
      const x = this.margin + c * colW + 5;
      this._pushStream(`BT /F2 8.5 Tf 1 1 1 rg ${x} ${this.cursorY + 2} Td (${this._escPdf(headers[c])}) Tj ET`);
    }
    this.cursorY -= rowH + 2;

    // Data rows
    for (let r = 0; r < rows.length; r++) {
      this._ensureSpace(rowH + 2);
      // Alternating stripe
      if (r % 2 === 0) {
        this.setColor(235, 240, 250);
        this.drawRect(this.margin, this.cursorY - 4, tableWidth, rowH, true);
      }
      // Grid lines
      this.setStrokeColor(200, 210, 225);
      this._pushStream("0.4 w");
      this.drawLine(this.margin, this.cursorY - 4, this.margin + tableWidth, this.cursorY - 4);

      for (let c = 0; c < colCount; c++) {
        const x = this.margin + c * colW + 5;
        const val = rows[r][c] != null ? String(rows[r][c]) : "";
        this._pushStream(`BT /F1 8.5 Tf 0.12 0.12 0.12 rg ${x} ${this.cursorY + 2} Td (${this._escPdf(val)}) Tj ET`);
      }
      this.cursorY -= rowH;
    }
    this.cursorY -= 6;
  }

  addBadge(text, bgColor, textColor = [255, 255, 255]) {
    this._ensureSpace(26);
    const textW = text.length * 6.5 + 20;
    this.setColor(...bgColor);
    // Rounded-ish rect (PDF doesn't have border-radius, use a filled rect)
    this.drawRect(this.margin, this.cursorY - 2, textW, 20, true);
    const r = (textColor[0] / 255).toFixed(3);
    const g = (textColor[1] / 255).toFixed(3);
    const b = (textColor[2] / 255).toFixed(3);
    this._pushStream(`BT /F2 9 Tf ${r} ${g} ${b} rg ${this.margin + 8} ${this.cursorY + 3} Td (${this._escPdf(text)}) Tj ET`);
    this.cursorY -= 28;
  }

  addPageBreak() {
    this._startPage();
  }

  _addFooters() {
    const totalPages = this.pages.length;
    for (let i = 0; i < totalPages; i++) {
      const p = this.pages[i];
      const footY = 28;
      // Left: branding
      p.streams.push(`BT /F1 7.5 Tf 0.45 0.52 0.62 rg ${this.margin} ${footY} Td (E.V.A — Evacuation Vigilance Assistant  |  Generated ${new Date().toLocaleString()}) Tj ET`);
      // Right: page number
      const pageText = `Page ${i + 1} of ${totalPages}`;
      p.streams.push(`BT /F1 7.5 Tf 0.45 0.52 0.62 rg ${this.pageWidth - this.margin - 55} ${footY} Td (${pageText}) Tj ET`);
      // Top line
      p.streams.push("0.72 0.78 0.85 RG 0.5 w");
      p.streams.push(`${this.margin} ${this.pageHeight - 38} m ${this.pageWidth - this.margin} ${this.pageHeight - 38} l S`);
      // Bottom line
      p.streams.push(`${this.margin} 42 m ${this.pageWidth - this.margin} 42 l S`);
    }
  }

  build() {
    this._addFooters();

    const objs = [...this.objects];
    const fontDict = Object.entries(this.fonts)
      .map(([alias, id]) => `/${alias} ${id} 0 R`)
      .join(" ");

    // Build page objects + content streams
    const pageObjIds = [];
    const pagesObjId = objs.length + 1;
    // Reserve slot for Pages obj
    objs.push({ id: pagesObjId, content: "" }); // placeholder

    for (const page of this.pages) {
      const streamContent = page.streams.join("\n");
      const streamObjId = objs.length + 1;
      objs.push({
        id: streamObjId,
        content: `<< /Length ${streamContent.length} >>\nstream\n${streamContent}\nendstream`
      });

      const pageObjId = objs.length + 1;
      objs.push({
        id: pageObjId,
        content: `<< /Type /Page /Parent ${pagesObjId} 0 R /MediaBox [0 0 ${this.pageWidth} ${this.pageHeight}] /Contents ${streamObjId} 0 R /Resources << /Font << ${fontDict} >> >> >>`
      });
      pageObjIds.push(pageObjId);
    }

    // Fill in Pages object
    const kidsStr = pageObjIds.map((id) => `${id} 0 R`).join(" ");
    objs[pagesObjId - 1].content = `<< /Type /Pages /Kids [${kidsStr}] /Count ${pageObjIds.length} >>`;

    // Catalog
    const catalogId = objs.length + 1;
    objs.push({
      id: catalogId,
      content: `<< /Type /Catalog /Pages ${pagesObjId} 0 R >>`
    });

    // Render PDF
    let pdf = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
    const offsets = [];

    for (const obj of objs) {
      offsets[obj.id] = pdf.length;
      pdf += `${obj.id} 0 obj\n${obj.content}\nendobj\n\n`;
    }

    // Xref table
    const xrefOffset = pdf.length;
    pdf += `xref\n0 ${objs.length + 1}\n`;
    pdf += "0000000000 65535 f \n";
    for (let i = 1; i <= objs.length; i++) {
      const off = offsets[i] || 0;
      pdf += `${String(off).padStart(10, "0")} 00000 n \n`;
    }

    pdf += `trailer\n<< /Size ${objs.length + 1} /Root ${catalogId} 0 R >>\n`;
    pdf += `startxref\n${xrefOffset}\n%%EOF\n`;

    return pdf;
  }

  download(filename) {
    const pdfString = this.build();
    // Convert to binary blob properly
    const bytes = new Uint8Array(pdfString.length);
    for (let i = 0; i < pdfString.length; i++) {
      bytes[i] = pdfString.charCodeAt(i) & 0xff;
    }
    const blob = new Blob([bytes], { type: "application/pdf" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
}

/**
 * E.V.A Incident Tracker & PDF Report System
 * Tracks disaster events, evacuation progress, and generates downloadable PDF reports.
 */
class EvaIncidentTracker {
  constructor() {
    this.STORAGE_KEY = "eva_incidents_v1";
    this.incidents = this._load();
    this.activeIncident = null;
  }

  _load() {
    try {
      const raw = localStorage.getItem(this.STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return [];
  }

  _save() {
    try {
      localStorage.setItem(this.STORAGE_KEY, JSON.stringify(this.incidents));
    } catch {}
  }

  startIncident(type, roomData, roster) {
    // Don't create duplicate if one is already active for the same type
    if (this.activeIncident && this.activeIncident.type === type && !this.activeIncident.endTime) {
      return this.activeIncident;
    }

    const totalInside = Object.values(roomData).reduce((s, v) => s + v, 0);
    const incident = {
      id: `INC-${Date.now()}`,
      type, // "fire" | "quake" | "dual" | "manual"
      startTime: new Date().toISOString(),
      endTime: null,
      durationSec: null,
      roomsAtStart: { ...roomData },
      totalInsideAtStart: totalInside,
      rosterAtStart: roster.map((p) => ({
        uid: p.uid,
        name: p.name,
        room: p.room,
        wasSafe: p.safe
      })),
      evacuations: [],
      events: [
        {
          time: new Date().toISOString(),
          text: `${type.toUpperCase()} incident started. ${totalInside} person(s) inside Office Rooms 1 & 2.`
        }
      ],
      totalEvacuated: 0,
      totalRemaining: totalInside,
      resolved: false
    };

    this.incidents.push(incident);
    this.activeIncident = incident;
    this._save();
    return incident;
  }

  logEvacuation(uid, name, room, reader) {
    if (!this.activeIncident || this.activeIncident.endTime) return;
    this.activeIncident.evacuations.push({
      uid,
      name,
      room,
      reader,
      time: new Date().toISOString()
    });
    this.activeIncident.totalEvacuated = this.activeIncident.evacuations.length;
    this.activeIncident.totalRemaining = Math.max(
      0,
      this.activeIncident.totalInsideAtStart - this.activeIncident.totalEvacuated
    );
    this.activeIncident.events.push({
      time: new Date().toISOString(),
      text: `${name} [${uid}] evacuated from Room ${room} via RFID #${reader}.`
    });
    this._save();
  }

  logEvent(text) {
    if (!this.activeIncident || this.activeIncident.endTime) return;
    this.activeIncident.events.push({
      time: new Date().toISOString(),
      text
    });
    this._save();
  }

  endIncident() {
    if (!this.activeIncident || this.activeIncident.endTime) return;
    const now = new Date();
    this.activeIncident.endTime = now.toISOString();
    const startMs = new Date(this.activeIncident.startTime).getTime();
    this.activeIncident.durationSec = Math.round((now.getTime() - startMs) / 1000);
    this.activeIncident.resolved = true;
    this.activeIncident.events.push({
      time: now.toISOString(),
      text: "Incident resolved. All alarms cleared."
    });
    this._save();
    this.activeIncident = null;
  }

  getAll() {
    return [...this.incidents].reverse();
  }

  getById(id) {
    return this.incidents.find((inc) => inc.id === id) || null;
  }

  deleteById(id) {
    this.incidents = this.incidents.filter((inc) => inc.id !== id);
    this._save();
  }

  clearAll() {
    this.incidents = [];
    this.activeIncident = null;
    this._save();
  }

  generatePdf(incident) {
    const pdf = new EvaPdfBuilder();
    const typeLabel =
      incident.type === "fire"
        ? "FIRE EMERGENCY"
        : incident.type === "quake"
          ? "EARTHQUAKE ALERT"
          : incident.type === "dual"
            ? "DUAL EMERGENCY (Fire + Earthquake)"
            : "MANUAL ALARM";

    const startDt = new Date(incident.startTime);
    const endDt = incident.endTime ? new Date(incident.endTime) : null;

    // Header
    pdf.addTitle("E.V.A — EVACUATION INCIDENT REPORT");
    pdf.addSpacer(4);

    // Incident badge
    const badgeColor =
      incident.type === "fire" || incident.type === "dual"
        ? [220, 38, 38]
        : incident.type === "quake"
          ? [217, 119, 6]
          : [30, 64, 110];
    pdf.addBadge(typeLabel, badgeColor);
    pdf.addSpacer(4);

    // Summary
    pdf.addSubtitle("INCIDENT SUMMARY");
    pdf.addKeyValue("Incident ID", incident.id);
    pdf.addKeyValue("Type", typeLabel);
    pdf.addKeyValue("Status", incident.resolved ? "RESOLVED" : "ACTIVE (ONGOING)");
    pdf.addKeyValue("Start Time", startDt.toLocaleString());
    pdf.addKeyValue("End Time", endDt ? endDt.toLocaleString() : "Still active");
    if (incident.durationSec != null) {
      const mins = Math.floor(incident.durationSec / 60);
      const secs = incident.durationSec % 60;
      pdf.addKeyValue("Duration", `${mins} min ${secs} sec`);
    }
    pdf.addSpacer(4);

    // Occupancy
    pdf.addSubtitle("OCCUPANCY AT INCIDENT START");
    pdf.addKeyValue("Total Inside (Rooms 1 & 2)", String(incident.totalInsideAtStart));
    pdf.addKeyValue("Room 1", String(incident.roomsAtStart[1] || 0));
    pdf.addKeyValue("Room 2", String(incident.roomsAtStart[2] || 0));
    pdf.addSpacer(4);

    // Evacuation stats
    pdf.addSubtitle("EVACUATION RESULTS");
    pdf.addKeyValue("Total Evacuated (RFID verified)", String(incident.totalEvacuated));
    pdf.addKeyValue("Remaining (unaccounted)", String(incident.totalRemaining));
    const pct =
      incident.totalInsideAtStart > 0
        ? Math.round((incident.totalEvacuated / incident.totalInsideAtStart) * 100)
        : 100;
    pdf.addKeyValue("Muster Completion", `${pct}%`);

    if (pct >= 100) {
      pdf.addSpacer(4);
      pdf.addBadge("ALL PERSONNEL ACCOUNTED FOR", [0, 150, 80]);
    } else if (incident.resolved) {
      pdf.addSpacer(4);
      pdf.addBadge(`${incident.totalRemaining} PERSON(S) UNACCOUNTED`, [220, 38, 38]);
    }
    pdf.addSpacer(6);

    // Evacuation table
    if (incident.evacuations.length > 0) {
      pdf.addSubtitle("EVACUATION LOG (RFID Check-Ins at Safe Assembly Area)");
      const headers = ["#", "RFID UID", "Name", "From Room", "RFID Reader", "Time"];
      const rows = incident.evacuations.map((ev, i) => [
        String(i + 1),
        ev.uid,
        ev.name,
        `Room ${ev.room}`,
        `RFID #${ev.reader}`,
        new Date(ev.time).toLocaleTimeString()
      ]);
      pdf.addTable(headers, rows);
    }

    // Personnel roster at start
    if (incident.rosterAtStart && incident.rosterAtStart.length > 0) {
      pdf.addSubtitle("PERSONNEL ROSTER AT INCIDENT START");
      const headers2 = ["RFID UID", "Name", "Assigned Room", "Was Already Safe?"];
      const rows2 = incident.rosterAtStart.map((p) => [
        p.uid,
        p.name,
        `Room ${p.room}`,
        p.wasSafe ? "Yes (pre-evacuated)" : "No (inside building)"
      ]);
      pdf.addTable(headers2, rows2);
    }

    // Event timeline
    if (incident.events && incident.events.length > 0) {
      pdf.addSubtitle("EVENT TIMELINE");
      const headers3 = ["#", "Timestamp", "Event"];
      const rows3 = incident.events.map((ev, i) => [
        String(i + 1),
        new Date(ev.time).toLocaleTimeString(),
        ev.text
      ]);
      pdf.addTable(headers3, rows3);
    }

    // Footer note
    pdf.addSpacer(10);
    pdf.addDivider();
    pdf.addText(
      "This report was automatically generated by E.V.A — Evacuation Vigilance Assistant.",
      { size: 8, color: [120, 140, 165] }
    );
    pdf.addText(
      "Hardware: Arduino Uno (Flame) + ESP32 Wi-Fi (4x IR + 2x RFID) + Arduino Nano (Earthquake).",
      { size: 8, color: [120, 140, 165] }
    );

    const dateStr = startDt.toISOString().slice(0, 10);
    const timeStr = startDt.toLocaleTimeString().replace(/:/g, "-");
    pdf.download(`EVA-Incident-Report-${incident.type}-${dateStr}-${timeStr}.pdf`);
  }

  generateSummaryPdf(incidents, fromDate = null, toDate = null) {
    const pdf = new EvaPdfBuilder();

    pdf.addTitle("E.V.A — EVACUATION SUMMARY REPORT");
    pdf.addSpacer(4);

    let filtered = incidents;
    if (fromDate) {
      filtered = filtered.filter((inc) => new Date(inc.startTime) >= fromDate);
    }
    if (toDate) {
      const endOfDay = new Date(toDate);
      endOfDay.setHours(23, 59, 59, 999);
      filtered = filtered.filter((inc) => new Date(inc.startTime) <= endOfDay);
    }

    const fromStr = fromDate ? fromDate.toLocaleDateString() : "All time";
    const toStr = toDate ? toDate.toLocaleDateString() : "Present";
    pdf.addKeyValue("Report Period", `${fromStr}  to  ${toStr}`);
    pdf.addKeyValue("Generated", new Date().toLocaleString());
    pdf.addKeyValue("Total Incidents in Period", String(filtered.length));
    pdf.addSpacer(6);

    // Statistics
    pdf.addSubtitle("AGGREGATE STATISTICS");
    const fires = filtered.filter((i) => i.type === "fire" || i.type === "dual").length;
    const quakes = filtered.filter((i) => i.type === "quake" || i.type === "dual").length;
    const manuals = filtered.filter((i) => i.type === "manual").length;
    const totalEvac = filtered.reduce((s, i) => s + i.totalEvacuated, 0);
    const resolved = filtered.filter((i) => i.resolved).length;
    const avgDuration =
      resolved > 0
        ? Math.round(
            filtered.filter((i) => i.durationSec != null).reduce((s, i) => s + i.durationSec, 0) /
              resolved
          )
        : 0;

    pdf.addKeyValue("Fire Incidents", String(fires));
    pdf.addKeyValue("Earthquake Incidents", String(quakes));
    pdf.addKeyValue("Manual Alarms", String(manuals));
    pdf.addKeyValue("Total Personnel Evacuated", String(totalEvac));
    pdf.addKeyValue("Incidents Resolved", `${resolved} / ${filtered.length}`);
    if (avgDuration > 0) {
      pdf.addKeyValue("Avg Resolution Time", `${Math.floor(avgDuration / 60)} min ${avgDuration % 60} sec`);
    }
    pdf.addSpacer(6);

    // Incidents table
    if (filtered.length > 0) {
      pdf.addSubtitle("INCIDENT LIST");
      const headers = ["ID", "Type", "Start", "Duration", "Evacuated", "Remaining", "Status"];
      const rows = filtered.map((inc) => {
        const dur = inc.durationSec != null ? `${Math.floor(inc.durationSec / 60)}m ${inc.durationSec % 60}s` : "Ongoing";
        return [
          inc.id.replace("INC-", ""),
          inc.type.toUpperCase(),
          new Date(inc.startTime).toLocaleString(),
          dur,
          String(inc.totalEvacuated),
          String(inc.totalRemaining),
          inc.resolved ? "Resolved" : "Active"
        ];
      });
      pdf.addTable(headers, rows);
    } else {
      pdf.addText("No incidents found in the selected time period.", { color: [120, 140, 165] });
    }

    pdf.addSpacer(10);
    pdf.addDivider();
    pdf.addText(
      "This summary was automatically generated by E.V.A — Evacuation Vigilance Assistant.",
      { size: 8, color: [120, 140, 165] }
    );

    const dateStr = new Date().toISOString().slice(0, 10);
    pdf.download(`EVA-Summary-Report-${dateStr}.pdf`);
  }
}

window.EvaPdfBuilder = EvaPdfBuilder;
window.EvaIncidentTracker = EvaIncidentTracker;
