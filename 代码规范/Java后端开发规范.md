# Java 后端开发规范

更新时间：2026-12-02

本文件是 Java Coding Agent 唯一后端工程规范入口，不是业务事实源。历史分散规则已合并到本文；若历史材料与本文冲突，以本文为准。新增、修改接口和业务代码时，优先遵守本文；如与旧代码风格冲突，新代码按本文执行，旧代码在触碰时逐步调整。取舍顺序见第 1 节。

## 0. AI 工程化准入

- 当前不进入 Java Coding 阶段时，任何 Agent 都不得修改业务 Java。
- 只有 `${workspace_root}/00_工作进度_人类只读/当前编码指针.json` 为有效路由态、当前 contract 状态为 `codable` 或 `partially_codable`、且 `contract依赖索引.json` 当前 contract 条目的风险准入为 pass 时，才能修改业务 Java。
- `partially_codable` contract 必须有明确 `可实现范围` 和 `禁止实现范围`；未确认且影响编码范围的 open 风险必须 blocked，不得修改 Java。
- 需求依据只能来自当前 contract 及其 `fact_ref`、`risk_ref`、`decision_ref`、`spec_ref`。其中 `risk_ref` 不能当确定事实，`decision_ref` 必须指向人工决策日志。
- 不得用现有代码反推产品事实，不得补写 contract 未确认的业务规则，不得解析前端视觉样式。
- 按当前 contract 的业务组、业务对象、能力名、字段名和本文规范进行局部搜索。候选模块最多 3 个，候选入口文件最多 10 个，单轮关键词最多 8 个，扩展搜索最多 2 轮，可阅读全文的候选文件最多 20 个。
- 命中超过上限、同名对象多模块冲突、无入口文件或继续搜索需要读取无关资产时，记录 blocked。

## 0.1 业务域模块映射

| 业务域 | Maven 模块 |
|---|---|
| 会员、账号、渠道 | `framework-business/member` |
| 商品、装修 | `framework-business/mall` |
| 订单、DMS、发货 | `framework-business/order` |
| 积分、任务 | `framework-business/asset` |
| 社区、资讯 | `framework-business/community` |
| 消息 | `framework-business/message` |
| 库存 | `framework-business/inventory` |
| 统计 | `framework-business/bi` |

## 0.2 一期编译命令

Java Coding Agent 涉及 Java 代码变更后，至少在仓库根目录执行：

```powershell
mvn -pl framework-admin,framework-web,framework-external -am -DskipTests compile
```

编译失败时，只记录失败命令、失败模块、错误数量、首个错误、相关文件和最多 80 行日志摘要到 `${workspace_root}/05_实现映射/编译失败记录.md`。

## 1. 编码优先级与写法

改代码按这个顺序取舍，前面的项压过后面的项：

**业务实现 > 可读性 > 性能 > 优雅封装 > 其他**

- 业务结果还没实现、判断依据不对、状态来源不对时，不先做抽取、缓存、异步或分层。
- 业务已经对了，就保持人能顺着读完。不为了少几毫秒、少一个类，把一段判断拆散。
- 性能改写只针对已经量到的热点，并且改完仍能看出状态从哪来、为什么这样判。
- 封装只为两件事服务：同一判断多处只写一次，或把三方协议从业务判断里隔开。

### 1.1 不过度封装

没意义的深层封装不要写。多包一层、方法只把参数原样交给下一层，会让人追不到业务判断。

要抽出去的只有这些：

- 同一段判断在两处以上使用。
- 一段里同时有状态来源、分支依据和外部调用结果，留在原地会把主流程淹没。
- 三方验签、解密、报文解析，需要从 Controller 和业务状态流转里拿开。

不要抽的：

- 只调用一次、几行赋值或空判断就能看完的逻辑。
- 没有自己的判断、只转发一次调用的 Service、Component、Helper、Parser、Client。
- 为了以后可能复用先建的空层。

Controller 保持薄入口，用来把 HTTP 适配和业务状态分开。类的数量不因此增加。

### 1.2 注释

- 复杂业务写适量注释，说明判断依据和状态从哪来。例如：为什么这笔单不能继续发货、当前状态以哪张表的哪一列为准、重复回调为什么直接返回成功。
- 简单赋值、空判断、一眼能看懂的分支不写注释。
- 注释不复述代码，也不写「获取 xx」「判断 xx 是否为空」这种句子。
- `XxxService` 接口保留类职责。公开方法用一行中文写业务结果；简单 CRUD 也是一行，不复述方法名。实现类的公开方法不把接口说明再写一遍。

### 1.3 Import（禁止全限定名）

方法签名、字段、局部变量、`new`、`throw`、泛型参数都先 `import`，再用短类名。这些位置禁止写全限定名。`import` 语句本身写全限定名。同包类和 `java.lang` 不需要 import。短类名冲突时改名或拆开引用，不要把包名写回正文。

错误：

```java
public JsonResult<Void> ship(@RequestBody @Validated com.wmeimob.infra.dao.req.ReqOrdersShipDto dto)
```

正确：

```java
import com.wmeimob.infra.dao.req.ReqOrdersShipDto;

public JsonResult<Void> ship(@RequestBody @Validated ReqOrdersShipDto dto)
```

## 2. 接口分层

- `framework-admin`、`framework-web`、`framework-external` 只做接口入口、参数装配、分页包装、鉴权上下文读取、日志注解，不写业务规则。
- Controller 必须保持“薄入口”：只负责 HTTP/网关协议适配、参数接收、参数校验、鉴权上下文读取、调用 service/component、组装统一返回；不得承载复杂业务流程或三方协议细节。
- 业务逻辑必须下沉到对应 `framework-business/*/*-service` 模块。
- 跨模块能力通过 `*-api` 暴露，不允许 controller 直接穿透其他业务模块 mapper。
- 不同业务进入 0.1 的 Maven 模块。订单不写进 `mall`，积分不写进 `order`。

## 3. Controller 接口格式

后台管理端接口必须具备：

- `@ApiOperation`。
- 请求映射注解：`@GetMapping`、`@PostMapping`、`@PutMapping`、`@DeleteMapping`。
- 返回统一使用 `JsonResult`。

Controller 映射必须保持单一业务语义：

- 禁止使用 `@RequestMapping({"/a", "/b"})`、`@GetMapping({...})`、`@PostMapping({...})` 等数组路径为同一接口承载多业务含义、兼容旧路径或灰度旧入口。
- 旧路径迁移应通过网关、Nginx、发布切换或人工确认的下线策略处理，不允许在业务 Controller 内静默兼容。
- 微信消息推送回调统一且仅使用 `/wechat/message`，不得额外挂 `/community/media-audit` 等业务语义别名。

资源主键传参（RESTful）：

- 对「单条资源」的详情、修改、删除、状态开关，主键优先放在 path：`GET/PUT/DELETE /resources/{id}`、`PUT /resources/{id}/enable`。
- 修改类接口若已用 path 传递 `{id}`，Controller 必须以 path 的 `id` 为准（如 `dto.setId(id)`），不得依赖 body 中的 id。
- 上述场景下，请求体 DTO 中的 `id` 字段必须在 Swagger 中屏蔽：`@ApiModelProperty(hidden = true)`，避免前端误以为 body 也要传 id。
- body 中即使带了 `id` 也可被忽略并覆盖；接口文档与联调约定只要求 path 传 id。
- 列表查询、批量操作、以及历史已落地的「整单 PUT + body.id」接口（如部分社区话题/帖子）不强制立刻改造；**新增接口**必须按 path 传主键执行。

Controller 瘦身规则：

- Controller 内禁止堆三方协议细节，例如微信回调验签、AES 解密、SHA1 计算、XML/JSON 报文解析、密文 padding 处理、AppID 校验、三方结果分发等。这些逻辑离开 Controller，落到已有业务 service，或一个自己做判断的协议组件。不要为同一次调用再拆只转发的 Helper，边界见 1.1。
- 纯算法或无状态转换可放 `util`，例如签名计算、AES 解密、XML 安全解析；依赖配置、需要日志、需要组合多个步骤的协议处理应放 Spring 管理的 `component/service`；涉及业务状态变更必须进入对应业务 service。
- 三方回调推荐结构：`XxxCallbackController` 只接收 `body/query` 并调用 `xxxCallbackService.verify(...)`、`xxxCallbackService.handle(...)`；协议解析组件输出 DTO；业务 service 根据 DTO 更新业务数据。
- Controller 可以保留少量只服务于接口适配的私有方法，例如简单类型转换、响应包装；一旦出现 `Cipher`、`MessageDigest`、`DocumentBuilderFactory`、复杂 JSON/XML 分支、三方状态映射、超过两层分支嵌套，应优先下沉。
- 禁止为了少建类把三方协议 SDK 级逻辑塞进 Controller。按这一次回调的实际职责选一个落点，例如 `XxxCallbackService` 或 `XxxParser`。同一条回调不要同时建 Client、Component、Parser、CallbackService 四层。

后台管理端的新增、修改、删除等写操作必须加 `@LogRecord`，必须写明 `subType`、`type`、`bizNo`、`extra`、`success`、`fail`。查询、详情、导出接口默认不加 `@LogRecord`，除非业务明确要求审计。

推荐格式：

```java
@ApiOperation(notes = "列表", value = "活动分页查询")
@GetMapping
public JsonResult<PagedResult<ActivityVO>> list(@Validated ActivityQuery query) {
    Page<?> page = PageHelper.startPage(query.getPageNum(), query.getPageSize());
    List<ActivityVO> list = activityService.list(query);
    return JsonResult.ok(PageUtil.of(page.getTotal(), list));
}
```

Controller 入参要善于使用 `@Validated`、`@NotNull`、`@NotEmpty`、`@NotBlank`、`@Length`、`@Min` 等校验注解，把必填、长度、数量下限这类基础校验交给参数模型表达，不要在 service 里写一大坨重复的空值判断。Controller 相关的 DTO、Query、VO、InputDto、OutputDto 字段必须使用 `@ApiModelProperty` 写清楚接口含义、枚举取值或业务口径；Entity 不强制添加接口说明，也不要为了 Swagger 省事直接把 Entity 当作接口入参。请求体推荐写法：

```java
@ApiOperation(notes = "新增", value = "新增活动")
@PostMapping
@LogRecord(subType = "新增", type = MODULE, bizNo = "{{#_ret.getData()}}", extra = "{{#dto}}", success = "{{#_ret}}", fail = "{{#_errorMsg}}")
public JsonResult<Long> create(@Validated @RequestBody ActivityCreateDTO dto) {
    return JsonResult.ok(activityService.create(dto));
}
```

新增接口时，类内必须定义清晰的模块名常量：

```java
private static final String MODULE = "活动管理";
```

## 4. 分页规范

- 分页必须放在 controller 层处理。
- service 层返回 `List<T>`，不要返回 `PagedResult<T>`、`PagedScrollResult<T>`。
- service 层不要调用 `PageHelper.startPage(...)`、`PageUtil.scrollPage(...)`、`PageUtil.of(...)`。
- controller 负责 `PageHelper.startPage(...)` 和 `PageUtil.of(...)`。
- 小程序滚动分页同样由 controller 包装，service 只查询列表。
- **禁止**把 `page.getTotal()` 与列表查询写在同一表达式参数里。Java 方法参数从左到右求值，会先取 `total`（此时尚未执行 SQL，恒为 0），再执行查询，导致前端拿不到正确 `data.total`。
- 正确顺序：`PageHelper.startPage` → 先拿到 `List` → 再 `PageUtil.of(page.getTotal(), list)`。

正确写法：

```java
Page<?> page = PageHelper.startPage(query.getPageNum(), query.getPageSize());
List<ActivityVO> list = activityService.list(query);
return JsonResult.ok(PageUtil.of(page.getTotal(), list));
```

错误写法（total 恒为 0）：

```java
Page<?> page = PageHelper.startPage(query.getPageNum(), query.getPageSize());
// 禁止：getTotal() 在 list 查询之前被求值
return JsonResult.ok(PageUtil.of(page.getTotal(), activityService.list(query)));
```

例外：旧代码暂不强行全量改造，但本次之后新增代码必须遵守；触碰旧分页方法时顺手迁移到 controller。

## 5. 日志规范

只有后台管理端写操作必须有 `@LogRecord`：

- 新增：`subType = "新增"`，`bizNo` 优先记录返回 ID 或业务编号。
- 修改：`subType = "修改"`，`bizNo` 记录主键或业务编号，`extra` 放 DTO/InputDto。
- 删除：`subType = "删除"`，`bizNo` 记录删除对象主键。

查询、详情、导出、小程序端接口默认不加 `@LogRecord`。

运行日志要求：

- 对接三方系统、外部接口、支付/物流/E-HR/DMS 等外部调用时，必须使用 `log.info` 记录关键请求上下文、业务单号、接口名、调用结果摘要；发生异常时必须使用 `log.error` 记录异常和关键上下文。
- 三方系统链路同时包括主动调用和被动回调：成功或关键节点使用 `log.info` 记录业务键、三方接口名、traceId/orderNo 等关键上下文和结果摘要；调用失败、三方失败码、验签失败、解密失败、报文解析失败、业务处理异常、关键字段缺失导致无法处理时，必须使用 `log.error`。
- 对接三方时绝不能吞掉异常；禁止空 `catch`、只 `printStackTrace`、只返回 `null/false` 而不记录原因。异常应记录后继续抛出，或转换成明确的业务失败结果。
- 前端触发的新增、修改、删除等写操作，必须使用 `log.info` 记录操作入口、业务主键/业务编号、操作者、关键参数摘要；容易出异常或涉及状态流转、积分扣减、订单支付、发货等高风险位置，酌情增加 `log.error`。
- 运行日志不得输出密码、Token、access_token、signature、EncodingAESKey、手机号全量、身份证、密钥、完整密文或完整回调 body；必要时只记录脱敏值、截断摘要、报文长度和业务键。

## 6. DTO/Query/VO 命名

- 查询参数：`XxxQuery`。
- 新增入参：`XxxCreateDTO`、`XxxSaveDTO`，或沿用当前模块已有 `XxxCreateInputDto` 风格。
- 修改入参：`XxxUpdateDTO`、`XxxModifyDTO`，或沿用当前模块已有 `XxxUpdateInputDto` 风格。
- 不使用 `Command` 后缀，类似 `SaveCommand`、`CreateCommand`、`UpdateCommand` 的命名不要再新增；触碰旧代码时逐步改成 DTO/InputDto 风格。
- 返回对象：`XxxVO` 或沿用当前模块已有 `XxxOutputDto` 风格。
- 同一模块内命名必须统一，禁止同一业务混用多套命名。
- Entity、DTO、Query、VO 能用 Lombok 就用 Lombok：常规数据对象默认使用 `@Data`、`@Builder`、`@NoArgsConstructor`、`@AllArgsConstructor`，不要手写成片 getter/setter/构造器；枚举字段 getter 使用 `@Getter`，只保留有业务含义的静态辅助方法。
- DTO/Query 必填字段必须优先使用注解表达，例如 `@NotNull`、`@NotEmpty`、`@NotBlank`；集合入参用 `@NotEmpty`，字符串非空用 `@NotBlank`，对象/数字必填用 `@NotNull`，数量下限用 `@Min`。
- 所有 Controller 相关的 VO、DTO、Query、InputDto、OutputDto 字段都必须加 `@ApiModelProperty` 说明；说明要写业务含义，不只重复字段名。涉及状态、类型、来源、支付方式、订单状态等枚举字段时，必须写清楚可选值含义或指向对应枚举。
- Entity 只表达数据库结构，不作为接口文档模型；后台维护类接口不要直接用 Entity 接收前端参数，应拆出 DTO/InputDto，避免前端可传持久化字段。

### 6.0 `@ApiModel` 类级注解（前端代码生成）

Controller 暴露给前端的 VO、DTO、Query、InputDto、OutputDto（含嵌套模型）若使用 `@ApiModel`，必须同时写 `value` 与 `description`，保证 Swagger 模型名稳定、便于前端代码生成器识别。

- `value`：固定为 **Java 类名**（如 `TaskCenterSurveySubmitDTO`），禁止用中文或随意别名。
- `description`：中文业务说明（如「问卷提交」）。
- **禁止**简写 `@ApiModel("中文说明")`：只传位置参数时，部分生成器会把中文当成模型名，导致生成失败或命名错乱。

正确示例：

```java
@ApiModel(value = "TaskCenterSurveySubmitDTO", description = "问卷提交")
@Data
public class TaskCenterSurveySubmitDTO {
    // ...
}
```

错误示例：

```java
@ApiModel("问卷提交") // 禁止
```

### 6.1 日期时间入参绑定

接口入参中的 `java.util.Date`（含 `beginTime`/`endTime`、业务时间起止等）必须按绑定方式选择注解，二者职责不同：

| 绑定方式 | 适用场景 | 必须使用的注解 |
|---|---|---|
| Query / 表单字段（`GET` 查询参数、`application/x-www-form-urlencoded`） | 列表筛选、导出条件等 | `@DateTimeFormat(pattern = "...")` |
| JSON 请求体 / 响应体字段（`@RequestBody`、VO 出参） | 新增、修改 Body，或接口返回时间 | `@JsonFormat(pattern = "..." , timezone = "GMT+8")` |

约定：

- 日期时间默认 pattern：`yyyy-MM-dd HH:mm:ss`；仅日期默认：`yyyy-MM-dd`。前后端联调按此格式传参。
- 同一字段若既可能出现在 Query 又可能出现在 JSON，可同时标注 `@DateTimeFormat` 与 `@JsonFormat`。
- **禁止**仅依赖 `@JsonFormat` 承接 GET Query 中的 `Date`：`@JsonFormat` 只参与 Jackson JSON 序列化/反序列化，不参与 Spring MVC 的 Query/表单参数转换。
- 管理端、小程序端启动类所在应用应注册统一的 `String` → `Date` 转换器（见 `StringToDateConverter`），作为全局兜底；新增或修改含 `Date` 的 Query 时，字段上仍必须写 `@DateTimeFormat`，不得省略。
- 前端传值示例：`beginTime=2026-07-16 00:00:00`（URL 编码后为空格或 `%20`）；不要使用仅 `@JsonFormat`、无 `@DateTimeFormat` 的 Query 模型去接此类参数。

推荐写法（Query）：

```java
@ApiModelProperty("开始时间")
@DateTimeFormat(pattern = "yyyy-MM-dd HH:mm:ss")
private Date beginTime;

@ApiModelProperty("结束时间")
@DateTimeFormat(pattern = "yyyy-MM-dd HH:mm:ss")
private Date endTime;
```

推荐写法（JSON Body / VO，可与 `@DateTimeFormat` 并存）：

```java
@ApiModelProperty("发放时间")
@JsonFormat(locale = "zh", pattern = "yyyy-MM-dd HH:mm:ss", timezone = "GMT+8")
@DateTimeFormat(pattern = "yyyy-MM-dd HH:mm:ss")
private Date adjustTime;
```

## 7. Service 设计

- Service 必须采用“接口 + 实现类”结构，参考 `SysUserService`：`service` 包下只放 `XxxService` 接口，`service.impl` 包下放 `XxxServiceImpl` 实现类，并通过 `implements XxxService` 承接业务方法；controller 和其他模块默认依赖接口，不直接依赖实现类。
- 注释按 1.2。接口公开方法一行写清业务结果；实现类公开方法不重复。复杂私有逻辑写判断依据和状态来源，例如状态流转、并发抢占、三方结果、补偿、事务或幂等边界。简单赋值、空判断、一眼能看懂的分支不写。
- service 方法表达业务动作，不表达 HTTP 概念。
- 查询列表返回 `List<T>`，详情返回单对象，写操作返回主键或 void。
- 同一判断在 controller 和多个 service 里重复出现时，收成一处。只出现一次、几行就能看完的校验留在原处，见 1.1。
- 不要为了“预留”提前实现当前 PRD/原型没有的业务闭环。
- 不要让 service 依赖 controller、request、response。

## 8. 消息队列与延时消息

- 需要异步解耦、事务后通知、延迟关闭、延迟取消、延迟刷新缓存等场景时，优先走消息事件，不要在业务主流程里直接 `new Thread`、`Timer`、`Thread.sleep` 或手写线程池。
- 所有多线程任务必须通过 Spring 管理的线程池执行，不允许直接 `new Thread`、`Executors.newFixedThreadPool(...)`、`ForkJoinPool.commonPool()` 或无边界异步。业务专用异步任务应定义有业务名的线程池 Bean，并通过 `@Resource(name = "...")` 注入。
- 下载中心、批量导出等耗时任务统一使用受管线程池，例如：

```java
@Resource(name = "downloadPoolExecutor")
private Executor downloadPoolExecutor;

CompletableFuture.runAsync(() -> {
    // 导出 & 更新任务
}, downloadPoolExecutor);
```

- 项目统一通过 `ApplicationService.mqSendService` 或注入 `MqSendService` 发送事件；参考项目 `LX002459-zanyangjifenshangchengxiaochengxu-java` 的 `MqSendService`、`EventBusLocalSendServiceImpl` 写法：普通消息使用 `publish(event)`，延时消息使用 `publishDelay(event, delayInMilliseconds)`。
- 延迟时间变量统一使用毫秒语义命名，例如 `delayInMilliseconds`，不要混用秒、分钟等模糊变量名；如业务配置单位不是毫秒，转换处必须命名清晰。
- 消息事件必须定义明确事件对象，不要直接发送裸 `Map`、裸字符串或拼接 JSON；事件类名按 `XxxEvent` 命名，字段含义用注解或注释说明。
- 消息消费必须幂等：通过业务单号、主键、状态流转条件或唯一记录防止重复执行。
- 延时消息只负责“到点触发再校验”，不能假设延迟期间业务状态不变；消费时必须重新查询当前状态并判断是否仍需要执行。
- 当前项目如需要延时能力，先按参考项目补齐 `MqSendService.publishDelay(...)` 与本地/正式实现，再写业务调用，不要在业务服务里临时绕开。
- 涉及金额、积分、库存、订单支付、退款、账户余额、下载任务状态推进等敏感写操作，如存在并发提交、重复回调、重复点击或异步重试风险，必须加分布式锁；分布式锁统一使用项目 `LockUtil`，不得临时手写 Redis `setIfAbsent`、本地 `synchronized`、静态 `Map` 或数据库乐观锁替代跨实例锁。
- 分布式锁 key 必须包含业务语义和唯一业务键，例如订单号、支付单号、退款单号、任务 ID；锁范围只包住需要互斥的关键区，不要把三方 HTTP 调用、Excel 大文件生成等长耗时操作放进锁内。
- 所有三方回调、平台回调、支付回调、微信消息推送、异步审核回调、MQ 消费入口都必须幂等。幂等应优先通过三方流水号/业务单号唯一约束、状态流转条件、处理日志或业务主键去重实现；不能只依赖“回调通常只来一次”的假设。
- 回调处理必须先验签/解密/校验来源，再做幂等判断和业务状态推进；重复回调命中已完成状态时应返回成功并记录 `log.info`，不能重复扣积分、重复发货、重复更新金额、重复生成消息或重复替换媒体。

## 9. Mapper 和 SQL

- mapper 只做数据访问，不写业务判断。
- XML 中字段必须与 `doc/sql/baoshi_init.sql` 对齐。
- 新增表字段时同步更新实体、VO、Mapper XML 和必要索引。
- 不使用当前业务的旧表、旧字段不要继续引用。
- MySQL 单表查询、单表更新、单表删除、单表计数时，优先使用 `ExampleLambda`，参考参考项目写法：`new ExampleLambda<>(Entity.class).andEqualTo(Entity::getField, value).end()`；不要优先使用字符串字段名的 `Example.createCriteria().andEqualTo("field", value)`。
- `ExampleLambda` 的常用场景包括 `selectByExample`、`selectOneByExample`、`selectCountByExample`、`updateByExampleSelective`、`deleteByExample`。
- 简单等值、范围、like、in、not in 和排序必须优先写成 `ExampleLambda` 链式条件；等值使用 `andEqualTo/andNotEqualTo`，范围使用 `andGe/andLe/andGt/andLt`，排序使用 `orderByAsc/orderByDesc`。
- 已经使用 `ExampleLambda` 的查询，不得先 `.end()` 后再通过 `example.getOredCriteria().get(0)` 补普通条件；普通条件应在 `.end()` 前一次性链式表达。
- 禁止新增无必要的字符串字段查询，例如 `andGreaterThanOrEqualTo("field", value)`、`andLessThanOrEqualTo("field", value)`、`setOrderByClause("...")`；字段应优先通过 `Entity::getField` 方法引用表达。
- 只有复杂 OR、确需原生条件、框架不支持的组合条件，才允许使用 `ExampleLambda.apply(...)` 或 `Example.Criteria`；使用时必须在相邻注释或方法内说明原因和安全边界。`apply` 不得拼接未校验的用户输入。
- 涉及多个表 `join`、聚合统计、复杂排序、复杂字段投影时，可以使用 Mapper XML 自定义 SQL，并明确入参与返回 VO。
- 禁止把 SQL 条件字段名、排序字段名散落成魔法字符串；确需动态排序时，字段白名单必须用常量或枚举维护。

## 10. 常量、状态与枚举

- 状态值必须有枚举或常量承接，禁止在业务代码里散落魔法数字。
- 枚举注释要写清楚与原型/PRD的对应含义。
- 当前阶段不实现的状态可以保留字段，但不写业务流转。
- 全项目禁止魔法字符串和魔法数字：业务类型、状态、来源、操作类型、Redis Key、MQ topic/tag、配置 key、外部接口路径、消息模板、日志模块名等都必须使用常量类或枚举承接。
- 只有纯展示文案、异常提示文案、Swagger 描述、数据库字段注释这类天然文案可以直接写字符串。
- 常量命名要体现业务含义，不要出现 `TYPE_1`、`STATUS_2` 这类只有数字映射但看不出语义的名字。
- 同一业务含义只能有一个常量来源，禁止多个模块重复定义不同名字的同值常量；跨模块共用时放到对应 `*-api` 或 common 能力中。
- 后台日志 `MODULE` 常量必须定义在 controller 类内或模块级常量类中，禁止每个注解里反复手写模块字符串。

## 11. 编码前检查清单

每次编码前先确认：

- 已读取当前工作空间 `07_开发规范引用/Java后端开发规范.md`。
- 已确认本次改动先满足业务实现，再保证人能顺着读完；没有为了性能或分层把判断拆散。
- 已确认没有新增只转发一层、或只调用一次的碎方法。
- 已确认复杂业务注释写了判断依据和状态来源；简单赋值、空判断、一眼能看懂的分支没有注释。接口公开方法保留一行业务结果，实现类不重复。
- 已确认方法签名、字段、局部变量、`new`、`throw`、泛型参数使用 import 后的短类名，正文没有全限定名。
- 已确认本次业务属于哪个 Maven 模块。
- 已确认后台管理端写操作是否加了 `@LogRecord`。
- 已确认三方对接有 `log.info`/`log.error` 运行日志，异常没有被吞掉。
- 已确认三方回调验签、解密、解析、业务处理失败会记录 `log.error`，且日志不输出完整 body、token、签名、密钥或 access_token query。
- 已确认前端新增、修改、删除等写操作有 `log.info` 运行日志，高风险异常点有必要的 `log.error`。
- 已确认 Controller 没有用数组路径兼容旧入口或承载多个业务语义。
- 已确认新增的单条资源详情/修改/删除/状态开关接口主键走 path；path 已传 `{id}` 时，body DTO 的 `id` 已 `@ApiModelProperty(hidden = true)`，且 Controller 以 path id 为准。
- 已确认 Controller 没有承载三方验签、解密、协议解析或业务状态流转；下沉落在一个有判断的类上，没有再套空转发层。
- 已确认 Controller 入参使用 `@Validated`，DTO/Query 上的必填、长度、数量校验注解完整。
- 已确认 Controller 相关 DTO、Query、VO、InputDto、OutputDto 字段都有 `@ApiModelProperty`，Entity 没有被直接当接口入参滥用。
- 已确认类级 `@ApiModel` 使用 `@ApiModel(value = "类名", description = "中文说明")`，没有 `@ApiModel("中文")` 简写。
- 已确认 Query/表单中的 `Date` 字段使用了 `@DateTimeFormat`；JSON Body/VO 使用了 `@JsonFormat`；未把 `@JsonFormat` 当成 GET 日期参数的唯一注解。
- 已确认新增入参类没有使用 `Command` 后缀，优先使用 DTO/InputDto 风格。
- 已确认分页是否放在 controller。
- 已确认表、实体、Mapper XML 与 `baoshi_init.sql` 一致。
- 已确认 MySQL 单表条件查询优先使用 `ExampleLambda`，范围条件使用 `andGe/andLe/andGt/andLt`，排序使用 `orderByAsc/orderByDesc`，多表 join/聚合使用 Mapper XML。
- 已自查本次新增或修改 Java：不得新增无必要的 `getOredCriteria()`、`andGreaterThanOrEqualTo`、`andLessThanOrEqualTo` 等字符串 `Criteria` 查询；如因复杂 OR、原生条件或框架不支持而保留 `apply`/`Criteria`，已说明原因。
- 已确认异步/延时场景走 `MqSendService` 或 Spring 管理的业务线程池，没有手写线程、临时线程池或无边界异步。
- 已确认批量导出、下载中心等耗时任务使用命名线程池，例如 `downloadPoolExecutor`，并通过 `CompletableFuture.runAsync(..., downloadPoolExecutor)` 执行。
- 已确认金额、积分、库存、订单支付、退款、账户余额等敏感并发写操作需要加锁时统一使用 `LockUtil`，没有手写 Redis 锁或本地锁冒充分布式锁。
- 已确认三方回调、平台回调、微信消息推送、异步审核回调、MQ 消费入口具备幂等保护，重复回调不会重复扣减、重复发货、重复生成消息或重复推进状态。
- 已确认新增代码没有魔法字符串、魔法数字。
- 已确认没有引入优惠券、直播、售后、老会员卡等本期已删除旧业务。

## 12. 验证要求

- 涉及 Java 代码变更后至少执行：

```bash
mvn -pl framework-admin,framework-web,framework-external -am -DskipTests compile
```

- 涉及 SQL 结构时，应额外检查 `doc/sql/baoshi_init.sql` 能否从空库执行。


