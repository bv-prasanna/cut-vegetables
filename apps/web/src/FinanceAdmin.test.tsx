import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe,it,expect} from 'vitest';
import FinanceAdmin from './FinanceAdmin';
describe('finance workspace disclosure and loading UI',()=>{
 it('shows the finance control centre and all ledger summaries',()=>{
  const html=renderToStaticMarkup(<FinanceAdmin base="/api" token="test-token" onSessionExpired={()=>{}}/>);
  expect(html).toContain('Invoices, collections &amp; credits');
  expect(html).toContain('Reconcile delivered orders, record receipts and track outstanding balances.');
  for(const label of ['Invoiced value','Outstanding','Receipts recorded','Approved credits','Receivables ageing'])expect(html).toContain(label);
  expect(html).toContain('Loading receivables ageing…');
  expect(html).toContain('role="alert"')===false;
 });
});
