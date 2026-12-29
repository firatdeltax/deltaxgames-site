/*
 * Başabaş hesabı: saf fonksiyonlar, DOM ve ağ yok. Sayfa window.Breakeven üzerinden kullanır.
 * Test: node --test int/finance_dashboard/test/breakeven.test.mjs
 *
 * Bütün sonuçlar bugünün parasıyladır: gelecekteki giderin lira tutarı kur kadar artar varsayılır,
 * dolar geliri bugünkü kurla çevrilir. Tek erime devlet desteğindedir: lira tutarı ödeme gününün
 * kuruyla sabitlenir, para ise `delay` ay sonra gelir.
 *
 * Buradaki varsayılanlar genel örnektir. Repo herkese açık: gerçek plan rakamları yazılmaz,
 * onlar API'deki `scenarios` koleksiyonunda durur.
 */
(function (root) {
  'use strict';

  const SCN = ['good', 'mid', 'bad'];
  const PERIODS = ['w', 'm', 'y'];

  const DEFAULTS = {
    price: 9.99, discount: 15, otherLoss: 15,          // $; %; % (bölge fiyatı, satış vergisi, iade)
    organic: 5000, budget: 0,                          // çıkış günü wishlist; reklam $
    extra: 0, monthly: null, otherIncome: 0, fx: null, // ₺; ₺/ay (null: sayfadan); ₺; 1 $ kaç ₺ (null: sayfadan)
    launch: null,                                      // YYYY-MM-DD (null: bugünden 6 ay sonra)
    refMkt: true, refMktPct: 50, refCom: true, refComPct: 50, delay: 8, slide: 1.7, // destek; ay; aylık lira kaybı %
    steamCut: 30, usShare: 30, usTax: 10, exempt: 80, corpTax: 25, dividend: 15,
    // Satış senaryosu: w, m, y organik wishlist'in satışa dönme oranı (birikimli), p alınan wishlist'in 1. yıl oranı.
    // cpw satış senaryosuna ait DEĞİL: good/mid/bad burada reklamın ucuz/orta/pahalı wishlist maliyetidir ($), `ad` ile seçilir.
    good: { w: 20, m: 28, y: 63, cpw: 0.6, p: 20 },
    mid: { w: 15, m: 21, y: 47, cpw: 1, p: 15 },
    bad: { w: 10, m: 14, y: 32, cpw: 1.5, p: 10 },
  };

  // Oyun başına yıllık destek tavanı, ₺ (10962 sayılı Karar: md. 17 tanıtım, md. 22 komisyon).
  const CAP_MKT = 15e6;
  const CAP_COM = 4e6;

  const isNum = (x) => typeof x === 'number' && isFinite(x);
  const pct = (x) => Math.min(100, Math.max(0, x)) / 100;
  const pos = (x) => Math.max(0, x);

  /** Bugünün ayından sonraki aydan çıkış ayına kadar (dahil) kaç ay gideri var. */
  function monthsLeft(today, launch) {
    const a = today.split('-').map(Number), b = launch.split('-').map(Number);
    return Math.max(0, b[0] * 12 + b[1] - (a[0] * 12 + a[1]));
  }

  function plusMonths(day, n) {
    const p = day.split('-').map(Number), i = p[0] * 12 + (p[1] - 1) + n;
    return Math.floor(i / 12) + '-' + String((i % 12) + 1).padStart(2, '0') + '-01';
  }

  /**
   * Kullanıcının değerlerini (v) varsayılanlar ve sayfanın canlı rakamlarıyla birleştirir.
   * live: { spent ₺, monthly ₺, fx, today 'YYYY-MM-DD' }
   */
  function resolve(v, live) {
    v = v || {};
    const pick = (o, d, k) => (o && isNum(o[k]) ? o[k] : d[k]);
    const i = { live: live };
    for (const k in DEFAULTS) {
      const d = DEFAULTS[k];
      if (typeof d === 'boolean') i[k] = typeof v[k] === 'boolean' ? v[k] : d;
      else if (typeof d === 'number') i[k] = pos(pick(v, DEFAULTS, k));
    }
    for (const s of SCN) {
      i[s] = {};
      for (const k in DEFAULTS[s]) i[s][k] = pos(pick(v[s], DEFAULTS[s], k));
    }
    i.monthly = isNum(v.monthly) ? pos(v.monthly) : pos(live.monthly || 0);
    i.fx = isNum(v.fx) && v.fx > 0 ? v.fx : live.fx || 0;
    i.ad = SCN.includes(v.ad) ? v.ad : 'mid';
    i.launch = /^\d{4}-\d{2}-\d{2}$/.test(v.launch || '') ? v.launch : plusMonths(live.today, 6);
    i.months = monthsLeft(live.today, i.launch);
    return i;
  }

  /** Destek lirasının bugünkü değeri: 1 ₺, `delay` ay sonra kaç ₺ eder. */
  const erosion = (i) => Math.pow(1 + i.slide / 100, -i.delay);

  /** Bir kopyanın dolar zinciri. refund: Steam komisyon desteğinin bugünkü değeri. */
  function perCopy(i) {
    const gross = i.price * (1 - pct(i.discount)) * (1 - pct(i.otherLoss));
    const steam = gross * pct(i.steamCut);
    const us = (gross - steam) * pct(i.usShare) * pct(i.usTax);
    return { gross: gross, steam: steam, us: us, cash: gross - steam - us, refund: i.refCom ? steam * pct(i.refComPct) * erosion(i) : 0 };
  }

  /** Çıkış gününe kadarki masraf, ₺ (reklam hariç). */
  function fixedCosts(i) {
    const run = i.monthly * i.months;
    return { spent: i.live.spent, extra: i.extra, run: run, total: i.live.spent + i.extra + run };
  }

  const mktRefund = (i, budget) => (i.refMkt ? Math.min(budget * i.fx * pct(i.refMktPct), CAP_MKT) * erosion(i) : 0);
  const comRefund = (i, copies) => (i.refCom ? Math.min(copies * perCopy(i).steam * i.fx * pct(i.refComPct), CAP_COM) * erosion(i) : 0);

  const orgRate = (i, s, p) => pct(i[s][p]);
  /** Alınan wishlist'in oranı: 1. yıl oranı elle girilir, hafta ve ay organik eğrinin biçimini izler. */
  function paidRate(i, s, p) {
    return i[s].y > 0 ? pct(i[s].p) * Math.min(1, i[s][p] / i[s].y) : 0;
  }
  /** Seçili reklam maliyeti, bir wishlist kaç $. Satış senaryosundan bağımsızdır. */
  const adCost = (i) => i[i.ad].cpw;
  const paidWishlists = (i, budget) => (adCost(i) > 0 ? budget / adCost(i) : 0);

  function copiesAt(i, s, p, organic, budget) {
    return organic * orgRate(i, s, p) + paidWishlists(i, budget) * paidRate(i, s, p);
  }

  /**
   * Şirket vergisi, ₺. Oyun kârının `exempt` kısmı Teknokent istisnasıdır; destek geliri istisna dışıdır.
   * Oyun zarardaysa zarar destekten düşülür (sadeleştirme).
   */
  function companyTax(i, game, refunds) {
    const base = (game > 0 ? game * (1 - pct(i.exempt)) : game) + refunds;
    return pos(base) * pct(i.corpTax);
  }

  /**
   * Bir senaryonun bir dönem sonundaki durumu, ₺. Destek yalnızca 1. yıl satırına girer:
   * 1. haftada ve 1. ayda para henüz gelmemiştir.
   */
  function outcome(i, s, p, withRefund, over) {
    const organic = over && isNum(over.organic) ? over.organic : i.organic;
    const budget = over && isNum(over.budget) ? over.budget : i.budget;
    const copies = copiesAt(i, s, p, organic, budget);
    const sales = copies * perCopy(i).cash * i.fx;
    const refunds = withRefund && p === 'y' ? mktRefund(i, budget) + comRefund(i, copies) : 0;
    const game = sales + i.otherIncome - fixedCosts(i).total - budget * i.fx;
    const tax = companyTax(i, game, refunds);
    const net = game + refunds - tax;
    return { copies: copies, sales: sales, refunds: refunds, pre: game + refunds, tax: tax, net: net, pocket: pos(net) * (1 - pct(i.dividend)) };
  }

  /** Masrafı çıkaran kopya sayısı. extraCost: üstüne eklenecek ₺ (ör. çıkıştan sonraki yılın gideri). */
  function breakEven(i, withRefund, extraCost) {
    const c = perCopy(i);
    const need = fixedCosts(i).total + (extraCost || 0) + i.budget * i.fx - i.otherIncome - (withRefund ? mktRefund(i, i.budget) : 0);
    if (need <= 0) return 0;
    if (!(c.cash > 0 && i.fx > 0)) return Infinity;
    if (!withRefund || !i.refCom) return need / (c.cash * i.fx);
    const n = need / ((c.cash + c.refund) * i.fx);
    if (n * c.steam * i.fx * pct(i.refComPct) <= CAP_COM) return n;
    return (need - CAP_COM * erosion(i)) / (c.cash * i.fx);
  }

  /** O dönemin sonunda başabaş olmak için çıkış günü gereken organik wishlist. */
  function wishlistsNeeded(i, s, p, withRefund) {
    const n = breakEven(i, withRefund && p === 'y') - paidWishlists(i, i.budget) * paidRate(i, s, p);
    if (n <= 0) return 0;
    const r = orgRate(i, s, p);
    return r > 0 ? n / r : Infinity;
  }

  /** Reklama giden 1 doların 1. yıldaki net getirisi, $ (tavanlar hariç). 0'ın altı: reklam kendini çıkarmaz. */
  function adReturn(i, s, withRefund) {
    if (!(adCost(i) > 0)) return -1;
    const c = perCopy(i);
    return (paidRate(i, s, 'y') * (c.cash + (withRefund ? c.refund : 0))) / adCost(i) + (withRefund && i.refMkt ? pct(i.refMktPct) * erosion(i) : 0) - 1;
  }

  /** Reklamın başa baş kaldığı en yüksek wishlist maliyeti, $. */
  function maxCpw(i, s, withRefund) {
    const c = perCopy(i);
    const back = withRefund && i.refMkt ? pct(i.refMktPct) * erosion(i) : 0;
    return back >= 1 ? Infinity : (paidRate(i, s, 'y') * (c.cash + (withRefund ? c.refund : 0))) / (1 - back);
  }

  /** Şu anki bütçenin tek başına kazandırdığı, ₺: reklamlı sonuç eksi reklamsız sonuç, vergiden önce. */
  function adGain(i, s, withRefund) {
    return outcome(i, s, 'y', withRefund).pre - outcome(i, s, 'y', withRefund, { budget: 0 }).pre;
  }

  /**
   * Organik wishlist aynı kalırsa 1. yılı başabaş kapatacak toplam reklam bütçesi.
   * state: 'ok' (reklamsız da zarar yok), 'budget' (usd kadar reklam yeter), 'never' (reklam kendini çıkarmaz), 'cap' (destek tavanı yetmez)
   */
  function adsToClose(i, s, withRefund) {
    const f = (b) => outcome(i, s, 'y', withRefund, { budget: b }).pre;
    if (f(0) >= 0) return { state: 'ok', usd: 0 };
    if (!(adReturn(i, s, withRefund) > 1e-9) || !(i.fx > 0)) return { state: 'never', usd: Infinity };
    // Sonuç bütçeyle doğrusal artar; eğim yalnızca bir destek tavanı dolunca düşer. Parça parça ilk sıfırı ara.
    const caps = !withRefund ? [] : [
      i.refMkt ? CAP_MKT / (i.fx * pct(i.refMktPct)) : 0,
      i.refCom ? (CAP_COM / (perCopy(i).steam * i.fx * pct(i.refComPct)) - i.organic * orgRate(i, s, 'y')) * adCost(i) / paidRate(i, s, 'y') : 0,
    ].filter((b) => b > 0 && b < Infinity).sort((a, b) => a - b);
    let a = 0;
    for (const b of caps.concat(Infinity)) {
      const end = b < Infinity ? b : a + 1e6;
      const k = (f(end) - f(a)) / (end - a);
      const usd = k > 1e-9 ? a - f(a) / k : Infinity;
      if (usd < Infinity && usd <= b) return { state: 'budget', usd: usd };
      a = b;
    }
    return { state: 'cap', usd: Infinity };
  }

  /** Her reklam maliyeti × her satış senaryosu: dönem sonunda şirkette kalan, ₺. */
  function adGrid(i, p, withRefund) {
    return SCN.map((k) => {
      const j = Object.assign({}, i, { ad: k }), net = {};
      for (const s of SCN) net[s] = outcome(j, s, p, withRefund).net;
      return { ad: k, cpw: adCost(j), wishlists: paidWishlists(j, j.budget), net: net };
    });
  }

  function atPrice(i, price) {
    const j = Object.assign({}, i, { price: price });
    return { price: price, cash: perCopy(j).cash, no: breakEven(j, false), yes: breakEven(j, true), netNo: outcome(j, 'mid', 'y', false).net, netYes: outcome(j, 'mid', 'y', true).net };
  }

  root.Breakeven = {
    SCN, PERIODS, DEFAULTS, CAP_MKT, CAP_COM, monthsLeft, resolve, erosion, perCopy, fixedCosts, mktRefund, comRefund, paidRate,
    adCost, paidWishlists, copiesAt, companyTax, outcome, breakEven, wishlistsNeeded, adReturn, maxCpw, adGain, adsToClose, adGrid, atPrice,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
