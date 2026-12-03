/* Ett virtuellt Stream Deck XL, för att prova TKL:s deck med WebHID utan hårdvara (SD50, SD58).
 *
 * Skriptet byter navigator.hid mot ett XL som talar XL:s eget USB-protokoll. TKL:s kod och
 * Elgatos bibliotek (@elgato-stream-deck/webhid 7.8.0, apps/tkl/src/deckhid.ts) körs som de är,
 * precis som mot ett riktigt XL i Chrome eller Edge. Samma XL provar Tåg och spår i specens
 * prototyp (trainmeet-spec, tools/prov/virtuellt-xl.js).
 *
 * - XL:et heter Stream Deck XL med Elgatos tillverkar- och produktnummer (0x0fd9, 0x008f), och
 *   svarar med serienummer och firmware i sina egna rapporter (6 och 5);
 * - knapparnas bilder kommer som XL:et får dem: JPEG om 96 × 96 bildpunkter, vända i båda leden,
 *   i paket om 1 024 byte med knappens nummer, delens nummer och längden i paketets huvud.
 *   XL:et sätter ihop delarna, läser JPEG:en och vänder den rätt, och säger till om något
 *   paket har fel storlek, kommer i fel ordning eller inte går att läsa;
 * - ett tryck och ett håll går tillbaka som XL:ets egna rapporter (nummer 1, en byte per knapp
 *   från den fjärde), så att tiden mellan ned och upp är riktig tid, som när en person trycker;
 * - Rensa, Logga och Ljusstyrka (rapport 3) gör det de gör på XL:et;
 * - XL:et kan dras ur och sättas i igen: WebHID säger disconnect och connect, och ett urdraget
 *   XL svarar inte.
 *
 * Det som inte går att prova här är det man ser och känner: hur texten läses på XL:ets skärm,
 * och hur knapparna känns. Det provas på ett riktigt XL.
 *
 * Före skriptet kan window.TM_VIRTUELLT_XL sättas: { godkant: true } betyder att sidan redan
 * har fått använda XL:et (getDevices ger det), annars kommer det först med Anslut Stream Deck
 * (requestDevice). { upptaget: true } låtsas att ett annat program håller XL:et, som Elgatos
 * egen app kan göra. window.TMVirtuelltXL är XL:et för provet.
 */
(() => {
  'use strict';
  const VAL = Object.assign({ godkant: false, upptaget: false, serie: 'VIRTUELLT-XL' }, window.TM_VIRTUELLT_XL || {});
  const VENDOR = 0x0fd9, PRODUKT = 0x008f;              // Elgato, Stream Deck XL (andra utgåvan)
  const KOLUMNER = 8, RADER = 4, KNAPPAR = KOLUMNER * RADER, PX = 96;
  const PAKET = 1024, HUVUD = 8;                          // ett bildpaket med huvudet först
  const FIRMWARE = '1.01.000';
  // Skärmen bakom knapparna, ur Elgatos måttritning (docs.elgato.com/streamdeck/hid/), som
  // biblioteket har den: 1 024 × 600 bildpunkter, knapparna 96 × 96 med glappen emellan.
  const PANEL = { bredd: 1024, hojd: 600, vanster: 14, topp: 47, kolumnglapp: [32, 32, 33, 32, 32, 33, 32], radglapp: 39 };
  const ruta = i => {
    const c = i % KOLUMNER, r = Math.floor(i / KOLUMNER);
    let x = PANEL.vanster + c * PX;
    for (let k = 0; k < c; k++) x += PANEL.kolumnglapp[k];
    return { x, y: PANEL.topp + r * (PX + PANEL.radglapp), c, r };
  };
  const bytes = d => d instanceof Uint8Array ? d : ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : new Uint8Array(d);

  class VirtuelltXL extends EventTarget {
    constructor(serie) {
      super();
      this.vendorId = VENDOR; this.productId = PRODUKT; this.productName = 'Stream Deck XL';
      this.collections = [];
      this.opened = false; this.isatt = true; this.serie = serie;
      this.bild = new Array(KNAPPAR).fill(null);        // det XL:et visar, rättvänt, en canvas per knapp
      this.delar = new Map();                           // knapp → delarna av en bild på väg
      this.nr = new Array(KNAPPAR).fill(0);
      this.nere = new Uint8Array(KNAPPAR);
      this.ritade = 0; this.paket = 0; this.vantar = 0; this.rensningar = 0; this.ljus = null; this.fel = [];
      this.oninputreport = null;
      this.lyssnare = new Set();
    }
    andrat() { for (const f of this.lyssnare) f(); }
    oppen() { if (!this.opened) throw new DOMException('Enheten är inte öppen.', 'InvalidStateError'); }
    async open() {
      // Som WebHID: ett XL som redan är öppet kan inte öppnas igen, och ett som ett annat program
      // håller går inte att öppna alls.
      if (this.opened) throw new DOMException('The device is already open.', 'InvalidStateError');
      if (!this.isatt || VAL.upptaget) throw new DOMException('Failed to open the device.', 'NotAllowedError');
      this.opened = true;
    }
    async close() { this.opened = false; this.nere.fill(0); }
    async forget() { await this.close(); }

    // Knapparnas bilder: rapport 2, kommando 7. Huvudet är [2, 7, knapp, sist, längd (2), del (2)];
    // WebHID skickar rapportens nummer för sig, så resten börjar med 7.
    async sendReport(id, data) {
      this.oppen();
      const d = bytes(data);
      this.paket++;
      if (id !== 0x02 || d[0] !== 0x07) { this.fel.push(`okänd rapport ${id}/${d[0]}`); return; }
      if (d.length !== PAKET - 1) this.fel.push(`ett bildpaket är ${d.length + 1} byte, XL:et vill ha ${PAKET}`);
      const knapp = d[1], sist = d[2] === 1, langd = d[3] | (d[4] << 8), del = d[5] | (d[6] << 8);
      if (knapp >= KNAPPAR) { this.fel.push(`knapp ${knapp} finns inte på XL:et`); return; }
      if (langd > PAKET - HUVUD) { this.fel.push(`knapp ${knapp}: delen säger ${langd} byte`); return; }
      let p = this.delar.get(knapp);
      if (del === 0) p = { nasta: 0, bitar: [] };
      if (!p || del !== p.nasta) { this.fel.push(`knapp ${knapp}: del ${del} kom i fel ordning`); this.delar.delete(knapp); return; }
      p.bitar.push(d.slice(HUVUD - 1, HUVUD - 1 + langd)); p.nasta++;
      if (!sist) { this.delar.set(knapp, p); return; }
      this.delar.delete(knapp);
      await this.las(knapp, p.bitar);
    }
    async las(knapp, bitar) {
      const jpeg = new Uint8Array(bitar.reduce((n, b) => n + b.length, 0));
      let at = 0; for (const b of bitar) { jpeg.set(b, at); at += b.length; }
      if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) { this.fel.push(`knapp ${knapp}: bilden är inte en JPEG`); return; }
      const nr = ++this.nr[knapp];
      this.vantar++;
      try {
        const bmp = await createImageBitmap(new Blob([jpeg], { type: 'image/jpeg' }));
        if (bmp.width !== PX || bmp.height !== PX) this.fel.push(`knapp ${knapp}: bilden är ${bmp.width} × ${bmp.height}, inte ${PX} × ${PX}`);
        if (nr !== this.nr[knapp]) return;              // en nyare bild har redan kommit
        const cv = document.createElement('canvas'); cv.width = cv.height = PX;
        const ctx = cv.getContext('2d');
        // Biblioteket vänder bilden i båda leden, eftersom XL:ets skärm sitter upp och ned.
        ctx.translate(PX, PX); ctx.scale(-1, -1); ctx.drawImage(bmp, 0, 0, PX, PX);
        this.bild[knapp] = cv; this.ritade++;
        this.andrat();
      } catch (e) {
        this.fel.push(`knapp ${knapp}: bilden går inte att läsa (${e && e.message || e})`);
      } finally {
        this.vantar--;
      }
    }

    // Rapport 3: 8 är ljusstyrkan, 2 Elgatos logga och 5 rensar skärmen.
    async sendFeatureReport(id, data) {
      this.oppen();
      const d = bytes(data);
      if (id !== 0x03) { this.fel.push(`okänd inställning ${id}`); return; }
      if (d[0] === 0x08) this.ljus = d[1];
      else if (d[0] === 0x02 || d[0] === 0x05) { this.bild.fill(null); this.nr = this.nr.map(n => n + 1); if (d[0] === 0x05) this.rensningar++; this.andrat(); }
      else this.fel.push(`okänd inställning 3/${d[0]}`);
    }
    // Rapport 6 är serienumret och 5 firmware, med rapportens nummer först och längden sedan.
    async receiveFeatureReport(id) {
      this.oppen();
      const ut = new Uint8Array(32); ut[0] = id;
      const ascii = s => Array.from(s, ch => ch.charCodeAt(0) & 0x7f);
      if (id === 0x06) { ut[1] = this.serie.length; ut.set(ascii(this.serie), 2); }
      else if (id === 0x05) { ut[1] = 4 + FIRMWARE.length; ut.set(ascii(FIRMWARE), 6); }
      else this.fel.push(`okänd fråga ${id}`);
      return new DataView(ut.buffer);
    }

    // En knapp ned eller upp: rapport 1, [0, antal knappar (2), en byte per knapp].
    knapp(i, ned) {
      if (!this.opened || i < 0 || i >= KNAPPAR) return false;
      this.nere[i] = ned ? 1 : 0;
      const d = new Uint8Array(512); d[1] = KNAPPAR; d.set(this.nere, 3);
      const e = new Event('inputreport');
      Object.defineProperties(e, { device: { value: this }, reportId: { value: 0x01 }, data: { value: new DataView(d.buffer) } });
      this.dispatchEvent(e);
      if (typeof this.oninputreport === 'function') this.oninputreport(e);
      return true;
    }
  }

  const deck = new VirtuelltXL(VAL.serie);
  // Chrome minns att sidan har fått använda XL:et, också efter en omladdning: XL:et minns det
  // i sidans eget lager.
  const MINNE = 'tm-virtuellt-xl-godkant';
  const minns = () => { try { return localStorage.getItem(MINNE) === 'ja'; } catch (e) { return false; } };
  let godkant = !!VAL.godkant || minns();
  const hid = new EventTarget();
  hid.getDevices = async () => (godkant && deck.isatt ? [deck] : []);
  hid.requestDevice = async (opt) => {
    const filter = (opt && opt.filters) || [];
    if (filter.length && !filter.some(f => (f.vendorId === undefined || f.vendorId === VENDOR) && (f.productId === undefined || f.productId === PRODUKT))) return [];
    if (!deck.isatt) return [];                         // Chromes ruta är tom
    godkant = true;                                     // som när personen väljer XL:et i Chromes ruta
    try { localStorage.setItem(MINNE, 'ja'); } catch (e) { /* utan lager glöms det */ }
    return [deck];
  };
  // Dras XL:et ur stängs det, och WebHID säger disconnect; sätts det i säger WebHID connect.
  const handelse = (typ) => { const e = new Event(typ); Object.defineProperty(e, 'device', { value: deck }); hid.dispatchEvent(e); };
  function draUr() {
    deck.isatt = false; deck.opened = false; deck.nere.fill(0);
    deck.bild.fill(null); deck.nr = deck.nr.map(n => n + 1); deck.delar.clear(); deck.andrat();
    handelse('disconnect');
  }
  function sattI() { deck.isatt = true; handelse('connect'); }
  Object.defineProperty(navigator, 'hid', { value: hid, configurable: true });

  // XL:ets framsida: skärmen med knapparnas bilder där de sitter, och knapparnas ramar i glappen.
  function rita(cv, skala = 1) {
    cv.width = Math.round(PANEL.bredd * skala); cv.height = Math.round(PANEL.hojd * skala);
    const ctx = cv.getContext('2d');
    ctx.setTransform(skala, 0, 0, skala, 0, 0);
    ctx.fillStyle = '#16181c'; ctx.fillRect(0, 0, PANEL.bredd, PANEL.hojd);
    for (let i = 0; i < KNAPPAR; i++) {
      const { x, y } = ruta(i);
      ctx.fillStyle = '#000'; ctx.fillRect(x, y, PX, PX);
      if (deck.bild[i]) ctx.drawImage(deck.bild[i], x, y);
      ctx.strokeStyle = deck.nere[i] ? '#9aa4b2' : '#2b2f36'; ctx.lineWidth = 6;
      ctx.strokeRect(x - 5, y - 5, PX + 10, PX + 10);
    }
    return cv;
  }
  function knappVid(cv, ev) {
    const b = cv.getBoundingClientRect();
    const px = (ev.clientX - b.left) * PANEL.bredd / b.width, py = (ev.clientY - b.top) * PANEL.hojd / b.height;
    for (let i = 0; i < KNAPPAR; i++) {
      const { x, y } = ruta(i);
      if (px >= x - 12 && px < x + PX + 12 && py >= y - 16 && py < y + PX + 16) return i;
    }
    return -1;
  }
  // På provsidan: XL:et som en bild man kan trycka på. Ned och upp går som XL:ets egna rapporter,
  // så håll in är så långt man håller.
  function visa(behallare, skala = 0.75) {
    const cv = document.createElement('canvas');
    cv.style.width = Math.round(PANEL.bredd * skala) + 'px'; cv.style.touchAction = 'none'; cv.style.borderRadius = '18px';
    const om = () => rita(cv, Math.max(1, window.devicePixelRatio || 1) * skala);
    let nere = -1;
    cv.addEventListener('pointerdown', ev => { ev.preventDefault(); nere = knappVid(cv, ev); if (nere >= 0) { cv.setPointerCapture(ev.pointerId); deck.knapp(nere, true); om(); } });
    const upp = () => { if (nere >= 0) { deck.knapp(nere, false); nere = -1; om(); } };
    cv.addEventListener('pointerup', upp); cv.addEventListener('pointercancel', upp);
    cv.addEventListener('contextmenu', ev => ev.preventDefault());
    deck.lyssnare.add(om); om();
    behallare.appendChild(cv);
    return cv;
  }

  window.TMVirtuelltXL = {
    deck, PANEL, PX, KOLUMNER, RADER, ruta, visa, draUr, sattI,
    get godkant() { return godkant; },
    get upptaget() { return !!VAL.upptaget; },
    set upptaget(ja) { VAL.upptaget = !!ja; },
    ansikte(skala = 1) { return rita(document.createElement('canvas'), skala).toDataURL('image/png'); },
    // Bilden XL:et visar på knappen, som RGBA, för att jämföra med decket på skärmen
    pixlar(i) { const b = deck.bild[i]; return b ? b.getContext('2d').getImageData(0, 0, PX, PX).data : null; },
    get lugnt() { return deck.vantar === 0 && deck.delar.size === 0; },
  };
})();
