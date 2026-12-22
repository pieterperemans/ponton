import { describe, expect, it } from 'vitest';
import { extractMerchant, merchantKey, parseAmount, parseDate, parseKbcCsv, rowId } from './kbc';
import { isTransfer, looksLikePerson, matchRule } from './rules';
import { mask } from './ai';
import { sampleKbcCsv } from './sample';

describe('number and date parsing', () => {
  it('handles Belgian formats', () => {
    expect(parseAmount('-1.234,56')).toBe(-1234.56);
    expect(parseAmount('12,5')).toBe(12.5);
    expect(parseAmount('12.50')).toBe(12.5);
    expect(parseAmount('')).toBeUndefined();
    expect(parseDate('03/02/2026')).toBe('2026-02-03');
    expect(parseDate('3.2.26')).toBe('2026-02-03');
    expect(parseDate('2026-02-03')).toBe('2026-02-03');
  });
});

describe('merchant extraction', () => {
  it('pulls the merchant out of a card payment', () => {
    const d = 'BETALING MET DEBETKAART NUMMER 4871 04XX XXXX 1234 COLRUYT HALLE 15/03 OM 17.32 UUR BANCONTACT';
    expect(extractMerchant(d, '')).toBe('COLRUYT HALLE');
    expect(merchantKey('COLRUYT HALLE')).toBe('COLRUYT');
    expect(merchantKey('Colruyt Gent 1234')).toBe('COLRUYT');
    expect(merchantKey('BOL.COM')).toBe('BOL COM');
  });
  it("reads KBC's current card format (Bancontact, Maestro, Debit Mastercard, Apple Pay)", () => {
    const cases: [string, string][] = [
      ['BETALING VIA BANCONTACT 22-12 22-12-2026 OM 15.01 UUR SPAR KESSEL-LO BE3010 LEUVEN MET KBC-DEBETKAART 6703 42XX XXXX X999 3 KAARTHOUDER: JANSSENS AN', 'SPAR KESSEL-LO'],
      ['BETALING VIA DEBIT MASTERCARD 21-12 20-12-2026 OM 14.06 UUR DELHAIZE HEVERLEE BE3001 HEVERLEE MET APPLE PAY 5127 88XX XXXX 0000 VIRTUEEL KAARTNUMMER', 'DELHAIZE HEVERLEE'],
      ['BETALING VIA MAESTRO 10-12 09-12-2026 OM 22.08 UUR NOODLE BAR APS DK KOEBENHAVN S MET APPLE PAY 6703 42XX XXXX X999 3', 'NOODLE BAR APS'],
      ['BETALING VIA MAESTRO 08-12 07-12-2026 OM 20.05 UUR HM HOME DK0501 DK KOEBENHAVN K MET APPLE PAY 6703', 'HM HOME'],
      ['BETALING VIA BANCONTACT 14-12 12-12-2026 OM 11.18 UUR 7758 CO&GO WILSELE BE3012 WILSELE MET KBC-DEBETKAART 6703', 'CO&GO WILSELE'],
      ['BETALING VIA DEBIT MASTERCARD 21-12 19-12-2026 OM 12.41 UUR CCV*BAKKERIJ PEETERS BE3000 LEUVEN MET APPLE PAY 5127', 'BAKKERIJ PEETERS'],
      ['BETALING VIA DEBIT MASTERCARD 14-12 12-12-2026 OM 17.14 UUR SUMUP **JEUGDCLUB XYZ BE3000 LEUVEN MET APPLE PAY 5127', 'JEUGDCLUB XYZ'],
      ['BETALING VIA BANCONTACT 17-12 17-12-2026 OM 12.57 UUR JAN P2P MOBILE MET KBC-DEBETKAART 6703', 'JAN'],
      ['BETALING VIA DEBIT MASTERCARD 14-12 12-12-2026 OM 16.52 UUR LE FIT BE1180 UCCLE MET APPLE PAY 5127', 'LE FIT'],
    ];
    for (const [d, want] of cases) expect(extractMerchant(d, '')).toBe(want);
    expect(merchantKey('DELHAIZE HEVERLEE')).toBe('DELHAIZE');
    expect(matchRule('DELHAIZE HEVERLEE BETALING VIA DEBIT MASTERCARD', -10)).toBe('groceries');
    expect(matchRule('TERUGBETALING 01-12 WONINGKREDIET REFERENTIE 123', -900)).toBe('housing');
    expect(matchRule('AUTOMATISCH BELEGGEN 03-12 NAAR BELEGGING', -100)).toBe('savings');
  });
  it('reads savings-account exports and recognises interest', () => {
    const csv = 'Rekeningnummer;Datum;Omschrijving;Bedrag;Rekening tegenpartij;Naam tegenpartij\n' +
      'BE00 1111 2222 3333;29/01/2026;INSTANTOVERSCHRIJVING VAN BE00 4444 5555 6666;3000,00;BE00 4444 5555 6666;J JANSSENS\r' +
      'BE00 1111 2222 3333;31/03/2026;CREDITRENTE VAN BE00 1111 2222 3333 GETROUWHEIDSPREMIE 27,60;27,60;;';
    const { rows } = parseKbcCsv(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0].counterpartyAccount).toBe('BE00444455556666');
    expect(matchRule(`${rows[1].counterparty} ${rows[1].description}`, rows[1].amount)).toBe('other_income');
    expect(matchRule('DIVIDEND 2025 CERA CV', 8.68)).toBe('other_income');
  });
  it('reads the creditor of a direct debit', () => {
    expect(extractMerchant('EUROPESE DOMICILIERING SCHULDEISER : PROXIMUS REF. : 123', '')).toBe('PROXIMUS');
  });
  it('prefers the counterparty column', () => {
    expect(extractMerchant('whatever', 'ACME NV')).toBe('ACME NV');
  });
});

describe('KBC CSV', () => {
  const csv = sampleKbcCsv(new Date(2026, 10, 24));
  const res = parseKbcCsv(csv);

  it('parses every row of a KBC export', () => {
    expect(res.rows.length).toBe(csv.trim().split('\n').length - 1);
    expect(res.skipped).toBe(0);
    expect(res.rows[0].account).toBe('BE68539007547034');
  });
  it('gives stable, unique ids', () => {
    const ids = res.rows.map(rowId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(rowId(res.rows[0])).toBe(rowId({ ...res.rows[0] }));
  });
  it('rejects non-KBC files with a helpful message', () => {
    expect(() => parseKbcCsv('foo,bar\n1,2')).toThrow(/KBC/);
  });
  it('accepts French headers', () => {
    const fr = 'Numéro de compte;Date;Description;Montant;Devise\nBE1;01/02/2026;PAIEMENT;-5,00;EUR';
    const r = parseKbcCsv(fr);
    expect(r.rows[0]).toMatchObject({ date: '2026-02-01', amount: -5, description: 'PAIEMENT' });
  });
});

describe('rules', () => {
  it('categorises common Belgian merchants', () => {
    expect(matchRule('COLRUYT HALLE', -50)).toBe('groceries');
    expect(matchRule('PROXIMUS', -90)).toBe('utilities');
    expect(matchRule('UBER EATS', -20)).toBe('eating_out');
    expect(matchRule('UBER', -20)).toBe('transport');
    expect(matchRule('ACME NV LOON', 3000)).toBe('salary');
    expect(matchRule('ACME NV LOON', -3000)).toBeUndefined();
    expect(matchRule('HOUTHANDEL VERMEULEN', -40)).toBeUndefined();
  });
});

describe('privacy masking', () => {
  it('removes IBANs and card numbers before sending to Claude', () => {
    const m = mask('OVERSCHRIJVING NAAR BE68 5390 0754 7034 DEBETKAART 4871 04XX XXXX 1234');
    expect(m).not.toMatch(/5390|7034|1234/);
  });
});

describe('person-to-person transfers', () => {
  it("doesn't read a person's surname as a shop", () => {
    expect(looksLikePerson('JANSSENS TORFS')).toBe(true);
    expect(looksLikePerson('Guy BONTE, Barbara Defreyne')).toBe(true);
    expect(looksLikePerson('CRAPS - DE NEEF BV')).toBe(false);
    expect(looksLikePerson('SINT-GOEDELE BRUSSEL VZW')).toBe(false);
    expect(looksLikePerson('BOL.COM')).toBe(false);
    expect(isTransfer('INSTANTOVERSCHRIJVING NAAR 14-12 BE00 BEGUNSTIGDE: AN TORFS OM 09.02 UUR MET KBC MOBILE')).toBe(true);
    expect(isTransfer('BETALING VIA BANCONTACT 22-12 22-12-2026 OM 15.01 UUR TORFS LEUVEN')).toBe(false);
    expect(isTransfer('BETALING VIA BANCONTACT 26-10 25-10-2026 OM 16.08 UUR AN TORFS P2P MOBILE MET KBC-DEBETKAART')).toBe(true);
    expect(matchRule('AN TORFS INSTANTOVERSCHRIJVING NAAR AN TORFS', -5, 'AN TORFS')).toBeUndefined();
    expect(matchRule('TORFS LEUVEN BETALING VIA BANCONTACT', -5)).toBe('shopping');
    // Income rules still see the whole text.
    expect(matchRule('OV HULPREKENING OVERSCHRIJVING VAN OV HULPREKENING', 100, 'OV HULPREKENING')).toBe('salary');
  });
  it('files currency exchange under travel and meal-voucher top-ups under meal vouchers', () => {
    expect(matchRule('MUNTEN WISSELEN VAN EUR NAAR DKK', -400)).toBe('travel');
    expect(matchRule('MUNTEN WISSELEN VAN DKK NAAR EUR', 250)).toBe('travel');
    expect(matchRule('PLUXEE OVERSCHRIJVING NAAR', -20)).toBe('meal_vouchers');
  });
});
