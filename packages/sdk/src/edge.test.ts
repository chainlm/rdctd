import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clientAddress, isCloudflare } from './edge.ts'

const req = (h: Record<string, string>) => (name: string) => h[name]

test('isCloudflare: v4, v6 and mapped addresses', () => {
  assert.equal(isCloudflare('104.16.0.1'), true)
  assert.equal(isCloudflare('172.71.255.255'), true) // last of 172.64.0.0/13
  assert.equal(isCloudflare('172.72.0.0'), false)
  assert.equal(isCloudflare('::ffff:162.158.1.2'), true)
  assert.equal(isCloudflare('2606:4700:10::ac43:1'), true)
  assert.equal(isCloudflare('2a06:98c7:ffff::1'), true) // inside 2a06:98c0::/29
  assert.equal(isCloudflare('2a06:98c8::1'), false)
  assert.equal(isCloudflare('77.42.90.52'), false)
  for (const junk of ['', 'local', '1.2.3', '256.1.1.1', '1::2::3', '12345::', 'x']) assert.equal(isCloudflare(junk), false, junk)
})

test('clientAddress: Cloudflare header believed only from a Cloudflare peer', () => {
  // through Cloudflare: the proxy appended Cloudflare's address
  assert.equal(clientAddress(req({ 'x-forwarded-for': '162.158.10.1', 'cf-connecting-ip': '9.9.9.9' })), '9.9.9.9')
  // a client that also sent its own x-forwarded-for: only the last entry (what the proxy saw) counts
  assert.equal(clientAddress(req({ 'x-forwarded-for': '1.1.1.1, 104.23.1.1', 'cf-connecting-ip': '8.8.8.8' })), '8.8.8.8')
  // straight at the IP with a forged header: the connecting address
  assert.equal(clientAddress(req({ 'x-forwarded-for': '203.0.113.7', 'cf-connecting-ip': '1.2.3.4' })), '203.0.113.7')
  // forging a Cloudflare address earlier in the list does not help
  assert.equal(clientAddress(req({ 'x-forwarded-for': '104.16.0.1, 203.0.113.7', 'cf-connecting-ip': '1.2.3.4' })), '203.0.113.7')
  // from Cloudflare without its header: the Cloudflare address
  assert.equal(clientAddress(req({ 'x-forwarded-for': '104.16.0.1' })), '104.16.0.1')
  // not through the proxy (local, between containers): one shared key, the forged header ignored
  assert.equal(clientAddress(req({ 'cf-connecting-ip': '1.2.3.4' })), 'local')
  assert.equal(clientAddress(req({})), 'local')
})
