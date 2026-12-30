// Offline platform fixtures. Do not read the developer's live network settings.
import assert from 'node:assert/strict'
import { linuxEnvironmentProxy, macProxy, windowsProxy } from '../src/search/system-proxy.ts'

const at = (route, host) => route.resolve(new URL('https://' + host + '/asset'))
const endpoint = 'http://127.0.0.1:8899'
const direct = (route) => {
  assert.equal(route.status, 'direct')
  assert.equal(at(route, 'downloads.invalid'), undefined)
}
const rejected = (route) => {
  assert.equal(route.status, 'error')
  assert.doesNotMatch(route.detail, /secret|private|password/)
  assert.throws(() => at(route, 'downloads.invalid'), /代理/)
}
const mac = (keys) => macProxy('<dictionary> {\n' + keys + '\n}')
const proxy = mac(
  '  HTTPEnable : 1\n  HTTPProxy : proxy.invalid\n  HTTPPort : 80\n' +
    '  HTTPSEnable : 1\n  HTTPSProxy : 127.0.0.1\n  HTTPSPort : 8899\n  SOCKSEnable : 1\n' +
    '  ExcludeSimpleHostnames : 1\n  ExceptionsList : <array> {\n' +
    '    0 : *.local\n    1 : 10.0.0.0/8\n    2 : ::1\n    3 : cdn.*.invalid\n  }\n' +
    '  __SCOPED__ : <dictionary> {\n    en2 : <dictionary> {\n      HTTPSPort : 1234\n    }\n  }',
)
assert.equal(proxy.status, 'proxy')
assert.equal(at(proxy, 'github.com'), endpoint)
assert.equal(at(proxy, 'cdn.assets.invalid'), undefined)
assert.equal(at(proxy, 'cdn.assets.invalid.example'), endpoint)
assert.equal(at(proxy, 'downloads.local'), undefined)
assert.equal(at(proxy, 'localhost'), undefined)
assert.equal(at(proxy, '10.0.0.12'), undefined)
assert.equal(at(proxy, '[::1]'), undefined)
assert.equal(at(proxy, '[2001:db8::1]'), endpoint)
direct(mac('  HTTPSEnable : 0\n  HTTPSProxy : old.invalid\n  HTTPSPort : 8910'))
direct(mac(''))
rejected(macProxy(''))
rejected(mac('  HTTPSEnable : 1\n  HTTPSPort : 80'))
rejected(mac('  ProxyAutoConfigEnable : 1\n  ProxyAutoConfigURLString : https://secret.invalid'))
rejected(mac('  ProxyAutoDiscoveryEnable : 1'))
rejected(mac('  SOCKSEnable : 1'))

const windows = (server, enabled = 1, more = '') =>
  windowsProxy(
    'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings\r\n' +
      '    ProxyEnable    REG_DWORD    0x' +
      enabled +
      '\r\n' +
      '    ProxyServer    REG_SZ    ' +
      server +
      '\r\n' +
      '    ProxyOverride    REG_SZ    <local>;*.internal;cdn.invalid:443;api.invalid:8443\r\n' +
      more,
  )
const split = windows('http=proxy.invalid:8080;HTTPS=127.0.0.1:8899;socks=127.0.0.1:1080')
assert.equal(at(split, 'huggingface.co'), endpoint)
assert.equal(at(split, 'cdn.invalid'), undefined)
assert.equal(at(split, 'cdn.invalid:8000'), endpoint)
assert.equal(at(split, 'api.invalid'), endpoint)
assert.equal(at(split, 'api.invalid:8443'), undefined)
assert.equal(at(split, 'intranet'), undefined)
assert.equal(at(split, 'test.internal'), undefined)
assert.equal(at(split, 'test.internal.invalid'), endpoint)
assert.equal(at(windows('127.0.0.1:8899'), 'downloads.invalid'), endpoint)
assert.equal(at(windows('[::1]:3000'), 'downloads.invalid'), 'http://[::1]:3000')
direct(windows('127.0.0.1:8899', 0))
direct(windows('http=proxy.invalid:3128'))
rejected(windows('127.0.0.1:8899', 0, 'AutoConfigURL    REG_SZ    https://private.invalid/pac'))
rejected(windows('socks=127.0.0.1:1080'))
rejected(windows('https=secret:password@private.invalid:8080'))
rejected(windows('127.0.0.1:0'))
rejected(windows('https://private.invalid:8443'))

const env = linuxEnvironmentProxy({
  HTTPS_PROXY: 'http://other.invalid:3128',
  https_proxy: endpoint,
  NO_PROXY: ' localhost, example.org, .example.net,10.0.0.0/8,2001:db8::/32',
})
assert.equal(at(env, 'github.com'), endpoint)
assert.equal(at(env, 'example.org'), undefined)
assert.equal(at(env, 'www.example.org'), undefined)
assert.equal(at(env, 'www.example.net'), undefined)
assert.equal(at(env, 'badexample.org'), endpoint)
assert.equal(at(env, '[2001:db8::4]'), undefined)
assert.equal(at(env, '[2001:db9::4]'), endpoint)
assert.equal(at(linuxEnvironmentProxy({ HTTP_PROXY: endpoint, NO_PROXY: '*' }), 'github.com'), undefined)
direct(linuxEnvironmentProxy({ npm_config_https_proxy: endpoint }))
rejected(linuxEnvironmentProxy({ ALL_PROXY: 'socks5://localhost:8888' }))
rejected(linuxEnvironmentProxy({ HTTPS_PROXY: 'http://secret:password@private.invalid:3128' }))
console.log('System proxy fixtures passed for macOS, Windows, Linux, bypass rules and invalid routes')
