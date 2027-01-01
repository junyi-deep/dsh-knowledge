// Query-only expansion for offline source search. Keep a concept's alternatives
// together so "库存" matching stock AND inventory does not count twice.
const concepts: Record<string, string> = {
  库存: 'stock inventory',
  仓储: 'warehouse repository',
  仓库: 'repository repo warehouse',
  商品: 'product item goods',
  产品: 'product',
  价格: 'price pricing',
  余额: 'balance',
  账户: 'account',
  账号: 'account',
  订单: 'order orders',
  下单: 'order checkout',
  购物车: 'cart',
  优惠券: 'coupon voucher',
  折扣: 'discount',
  金额: 'amount',
  支付: 'pay payment',
  付款: 'pay payment',
  交易: 'transaction trade',
  结算: 'settle settlement checkout',
  退款: 'refund',
  回滚: 'rollback revert',
  撤销: 'revoke undo cancel',
  取消: 'cancel cancellation',
  预留: 'reserve reservation',
  预占: 'reserve hold',
  占用: 'hold reserve',
  锁定: 'lock',
  解锁: 'unlock',
  释放: 'release free',
  扣减: 'deduct decrement reduce',
  扣除: 'deduct subtract',
  补偿: 'compensate compensation',
  恢复: 'restore recover resume',
  登录: 'login signin',
  登陆: 'login signin',
  登出: 'logout signout',
  注销: 'logout revoke',
  注册: 'register signup registration',
  身份: 'identity',
  鉴权: 'auth authenticate authorize authorization',
  认证: 'auth authenticate authentication',
  授权: 'auth authorize authorization grant',
  权限: 'permission permissions access acl',
  角色: 'role',
  凭证: 'credential credentials',
  密钥: 'key secret',
  密码: 'password passwd',
  令牌: 'token jwt',
  票据: 'ticket token',
  用户: 'user users',
  客户端: 'client',
  服务端: 'server',
  会话: 'session conversation',
  消息: 'message',
  通知: 'notify notification',
  回调: 'callback hook',
  刷新: 'refresh renew',
  续期: 'renew refresh extend',
  过期: 'expire expired expiry expiration',
  验证: 'verify validate validation check',
  校验: 'validate verify check validation',
  签名: 'sign signature',
  加密: 'encrypt encryption',
  解密: 'decrypt decryption',
  证书: 'certificate cert tls',
  网络: 'network',
  代理: 'proxy',
  请求: 'request fetch',
  响应: 'response',
  重试: 'retry retries',
  退避: 'backoff',
  超时: 'timeout',
  限流: 'throttle limiter limit',
  熔断: 'breaker circuit',
  幂等: 'idempotent idempotency',
  去重: 'dedup deduplicate unique',
  并发: 'concurrent concurrency parallel',
  队列: 'queue',
  任务: 'task job',
  定时: 'timer cron schedule',
  调度: 'schedule scheduler',
  异步: 'async',
  同步: 'sync synchronize',
  线程: 'thread worker',
  缓存: 'cache',
  数据库: 'db database',
  连接: 'connect connection',
  事务: 'transaction tx',
  知识库: 'knowledge library',
  知识源: 'source',
  检索: 'search retrieve retrieval',
  搜索: 'search find',
  索引: 'index indexer',
  向量: 'vector embedding',
  文档: 'document doc',
  文件: 'file',
  图片: 'image',
  图谱: 'graph',
  标签: 'tag label',
  目录: 'dir directory folder',
  路径: 'path',
  日志: 'log logger',
  异常: 'exception error',
  错误: 'error',
  失败: 'fail failure failed',
  导入: 'import ingest',
  导出: 'export',
  上传: 'upload',
  下载: 'download',
  拉取: 'fetch pull',
  推送: 'push',
  扫描: 'scan',
  提取: 'extract extractor',
  解析: 'parse parser resolve',
  格式化: 'format formatter',
  分页: 'page pagination',
  排序: 'sort order',
  过滤: 'filter',
  批量: 'batch bulk',
  删除: 'delete remove',
  移除: 'remove delete',
  新增: 'add create insert',
  创建: 'create add insert',
  添加: 'add insert',
  保存: 'save store persist',
  写入: 'write save',
  加载: 'load',
  更新: 'update',
  修改: 'modify edit update',
  清理: 'clear cleanup clean',
  清空: 'clear reset',
  重置: 'reset',
  关闭: 'close stop shutdown',
  启动: 'start launch boot',
  初始化: 'init initialize setup',
  配置: 'config configuration settings',
  路由: 'route router',
  中间件: 'middleware',
  控制器: 'controller',
  构造函数: 'constructor',
  渲染: 'render',
  订阅: 'subscribe subscription',
  事件: 'event',
  监听: 'listen listener',
  发布: 'publish release',
  发送: 'send',
  邮件: 'mail email',
  验证码: 'otp captcha',
  手机号: 'phone mobile',
}
const phrases = new RegExp(
  Object.keys(concepts)
    .sort((a, b) => b.length - a.length)
    .join('|'),
  'gu',
)

/** Split XMLParser, lowerCamelCase and snake_case identically at query and index time. */
export function codeTokens(text: string): string[] {
  return (
    text
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/([A-Za-z])(\d)/g, '$1 $2')
      .replace(/(\d)([a-z])/g, '$1 $2')
      .toLowerCase()
      .match(/[a-z0-9]+/g) ?? []
  )
}

export function codeTerms(query: string): string[][] {
  const q = query.slice(0, 2048)
  const matches = [...q.matchAll(phrases)].map(([word]) => concepts[word])
  const english = codeTokens(q).filter(
    (word) => !/^(the|a|an|of|by|for|is|to|how|why|where|does|and|in)$/.test(word),
  )
  return [...new Set([...english, ...matches])].slice(0, 20).map((group) => group.split(' '))
}

// Only expand a complete term with a known equivalence. Expanding each
// token in a question independently can turn an unrelated match into evidence.
export function alternatives(query: string) {
  const key = query
    .trim()
    .toLowerCase()
    .replace(/^sign (in|out|up)$/, 'sign$1')
  const words = new Set<string>()
  for (const [name, terms] of Object.entries(concepts)) {
    if (name === key) words.add(terms.split(' ')[0])
    if (terms.split(' ').includes(key) && key.length > 3) words.add(name)
  }
  return [...words].slice(0, 2)
}
