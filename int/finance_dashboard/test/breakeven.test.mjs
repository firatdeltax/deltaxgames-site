// Başabaş hesabının testi. Çalıştır: node --test int/finance_dashboard/test/breakeven.test.mjs
// Rakamlar uydurmadır (repo herkese açık); beklenen değerler elle hesaplandı.
import test from 'node:test';
import assert from 'node:assert/strict';
import '../breakeven.js';

const B = globalThis.Breakeven;
const live = { spent: 100000, monthly: 20000, fx: 50, today: '2030-01-15' };
const V = { price: 10, discount: 10, otherLoss: 0, organic: 1000, budget: 0, launch: '2030-06-20', delay: 0, slide: 0 };
const mk = (o, l) => B.resolve({ ...V, ...o }, { ...live, ...l });
const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, a + ' ≠ ' + b);

test('kopya zinciri: fiyat → indirim → Steam → ABD stopajı → destek', () => {
  const c = B.perCopy(mk());
  near(c.gross, 9); near(c.steam, 2.7); near(c.us, 0.189); near(c.cash, 6.111); near(c.refund, 1.35);
  near(B.perCopy(mk({ otherLoss: 50 })).cash, 3.0555);
  assert.equal(B.perCopy(mk({ refCom: false })).refund, 0);
});

test('masraf çıkış gününe kadar: harcanan + ek + aylık × ay', () => {
  assert.equal(B.monthsLeft('2030-01-15', '2030-06-20'), 5);
  assert.equal(B.monthsLeft('2029-11-29', '2030-06-22'), 7);
  assert.equal(B.monthsLeft('2030-07-01', '2030-06-22'), 0);
  assert.equal(B.fixedCosts(mk()).total, 200000);
  assert.equal(B.fixedCosts(mk({ monthly: 1000, extra: 5000 })).total, 110000);
});

test('boş kutu sayfadaki değeri, geçersiz değer varsayılanı kullanır', () => {
  const i = B.resolve({ price: NaN, monthly: null, fx: null }, live);
  assert.equal(i.price, B.DEFAULTS.price);
  assert.equal(i.monthly, 20000);
  assert.equal(i.fx, 50);
  assert.equal(i.launch, '2030-07-01');
  assert.equal(B.resolve({ monthly: 0 }, live).monthly, 0);
});

test('başabaş kopyada vergiden önceki sonuç sıfırdır, vergi de sıfırdır', () => {
  const i = mk();
  near(B.breakEven(i, false), 200000 / (6.111 * 50));
  near(B.breakEven(i, true), 200000 / (7.461 * 50));
  for (const s of B.SCN) for (const r of [false, true]) {
    const o = B.outcome(i, s, 'y', r, { organic: B.wishlistsNeeded(i, s, 'y', r) });
    near(o.pre, 0, 1e-4); near(o.tax, 0, 1e-4); near(o.net, 0, 1e-4);
  }
  assert.equal(B.breakEven(mk({ otherIncome: 300000 }), false), 0);
  assert.equal(B.breakEven(mk({ price: 0 }), false), Infinity);
});

test('destek lirası beklerken erir', () => {
  near(B.erosion(mk({ delay: 2, slide: 10 })), 1 / 1.21);
  const a = B.outcome(mk({ budget: 1000 }), 'mid', 'y', true).refunds;
  const b = B.outcome(mk({ budget: 1000, delay: 2, slide: 10 }), 'mid', 'y', true).refunds;
  near(b, a / 1.21, 1e-6);
});

test('1. hafta ve 1. ayda destek sayılmaz', () => {
  const i = mk({ budget: 1000 });
  for (const p of ['w', 'm']) assert.equal(B.outcome(i, 'mid', p, true).net, B.outcome(i, 'mid', p, false).net);
  assert.ok(B.outcome(i, 'mid', 'y', true).net > B.outcome(i, 'mid', 'y', false).net);
});

test('alınan wishlist kendi oranıyla satar; hafta ve ay organik eğrinin biçimini izler', () => {
  const i = mk({ budget: 1000, organic: 0 });
  near(B.copiesAt(i, 'mid', 'y', 0, 1000), 150);
  near(B.copiesAt(i, 'mid', 'w', 0, 1000), 150 * 15 / 47);
  near(B.copiesAt(mk({ mid: { p: 47 } }), 'mid', 'w', 0, 1000), 150);
});

test('reklam: en yüksek maliyette getirisi sıfır, bütçe açığı kapatır', () => {
  for (const r of [false, true]) {
    const cpw = B.maxCpw(mk(), 'mid', r);
    near(B.adReturn(mk({ mid: { cpw } }), 'mid', r), 0, 1e-9);
  }
  // Orta: 0,15 × 6,111 = 0,92 $ < 1 $ → desteksiz reklam kendini çıkarmaz; destekle çıkarır.
  assert.equal(B.adsToClose(mk({ organic: 100 }), 'mid', false).state, 'never');
  const i = mk({ organic: 100 }), a = B.adsToClose(i, 'mid', true);
  assert.equal(a.state, 'budget');
  near(B.outcome(i, 'mid', 'y', true, { budget: a.usd }).pre, 0, 1e-3);
  assert.equal(B.adsToClose(mk({ organic: 1e5 }), 'mid', true).state, 'ok');
  near(B.adGain(mk({ budget: 1000 }), 'mid', false), (150 * 6.111 - 1000) * 50, 1e-6);
});

test('destek tavanları', () => {
  assert.equal(B.mktRefund(mk({}), 1e9), B.CAP_MKT);
  assert.equal(B.comRefund(mk({}), 1e9), B.CAP_COM);
  const i = mk({ extra: 5e7 }), n = B.breakEven(i, true);
  near(n * 6.111 * 50 + B.CAP_COM, 50200000, 1e-3);
  assert.equal(B.adsToClose(mk({ extra: 5e8, organic: 0 }), 'mid', true).state, 'cap');
});

test('tavan dolsa da kendini çıkaran reklam açığı kapatır', () => {
  // İyi: 0,20 × 6,111 / 0,60 = 2,04 $ → desteksiz de kârlı; destek gereken bütçeyi yalnızca düşürebilir.
  for (const extra of [1e6, 1e7, 2e7, 5e7, 2e8]) {
    const i = mk({ extra, organic: 0, ad: 'good', good: { cpw: 0.6 } }), no = B.adsToClose(i, 'good', false), yes = B.adsToClose(i, 'good', true);
    assert.equal(no.state, 'budget');
    assert.equal(yes.state, 'budget');
    assert.ok(yes.usd < no.usd);
    near(B.outcome(i, 'good', 'y', true, { budget: yes.usd }).pre, 0, 1e-2);
  }
});

test('vergi: oyun kârının istisna dışı kısmı ve desteğin tamamı; ortak cebi temettü oranını izler', () => {
  const i = mk();
  near(B.companyTax(i, 100000, 0), 5000);
  near(B.companyTax(i, 100000, 20000), 10000);
  near(B.companyTax(i, -50000, 20000), 0);
  const o = B.outcome(mk({ organic: 1e4 }), 'mid', 'y', false);
  near(o.pocket, o.net * 0.85, 1e-6);
  near(B.outcome(mk({ organic: 1e4, dividend: 0 }), 'mid', 'y', false).pocket, o.net, 1e-6);
  assert.equal(B.outcome(mk({ organic: 0 }), 'mid', 'y', false).pocket, 0);
});

test('fiyat arttıkça başabaş kopya düşer', () => {
  const i = mk(), n = [5, 10, 15].map((p) => B.atPrice(i, p).no);
  assert.ok(n[0] > n[1] && n[1] > n[2]);
  near(B.atPrice(i, 10).no, B.breakEven(i, false));
});

test('reklam maliyeti satış senaryosundan ayrı seçilir', () => {
  const o = { budget: 900, good: { cpw: 0.5 }, mid: { cpw: 1 }, bad: { cpw: 3 } };
  // Seçim yoksa ya da geçersizse Orta maliyet; üç satış senaryosu da aynı wishlist sayısını kullanır.
  assert.equal(B.paidWishlists(mk(o), 900), 900);
  assert.equal(B.paidWishlists(mk({ ...o, ad: 'x' }), 900), 900);
  assert.equal(B.paidWishlists(mk({ ...o, ad: 'good' }), 900), 1800);
  assert.equal(B.paidWishlists(mk({ ...o, ad: 'bad' }), 900), 300);
  near(B.copiesAt(mk(o), 'good', 'y', 1000, 900), 1000 * 0.63 + 900 * 0.2);
  near(B.copiesAt(mk(o), 'bad', 'y', 1000, 900), 1000 * 0.32 + 900 * 0.1);
});

test('9 sonuçlu tablo: her hücre o maliyet ve o satışla çıkan sonuçtur', () => {
  const o = { budget: 900, good: { cpw: 0.5 }, mid: { cpw: 1 }, bad: { cpw: 3 } };
  for (const r of [false, true]) {
    const g = B.adGrid(mk({ ...o, ad: 'bad' }), 'y', r);
    assert.deepEqual(g.map((x) => [x.ad, x.cpw, x.wishlists]), [['good', 0.5, 1800], ['mid', 1, 900], ['bad', 3, 300]]);
    for (const x of g) {
      for (const s of B.SCN) near(x.net[s], B.outcome(mk({ ...o, ad: x.ad }), s, 'y', r).net);
      assert.ok(x.net.good > x.net.mid && x.net.mid > x.net.bad);
    }
    for (const s of B.SCN) assert.ok(g[0].net[s] > g[1].net[s] && g[1].net[s] > g[2].net[s]);
  }
  // Bütçe 0 ise maliyet hiçbir şeyi değiştirmez.
  const z = B.adGrid(mk({ ...o, budget: 0 }), 'y', true);
  for (const s of B.SCN) { assert.equal(z[0].net[s], z[1].net[s]); assert.equal(z[1].net[s], z[2].net[s]); }
});
