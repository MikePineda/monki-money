# Changelog

## [0.7.0](https://github.com/MikePineda/monki-money/compare/v0.6.0...v0.7.0) (2026-12-24)


### Added

* **api:** add item spend and merchant breakdown reports ([f5a92cb](https://github.com/MikePineda/monki-money/commit/f5a92cb5ab428854a712f111a270a9c72f32006c))
* **api:** add the add_transaction, categorize and tag MCP write tools ([08b29b8](https://github.com/MikePineda/monki-money/commit/08b29b85fed85bb458dda3b5c581efa8690e40dc))
* **api:** add the find_receipt_matches and save_receipt MCP tools ([a4e626a](https://github.com/MikePineda/monki-money/commit/a4e626af5a00a2ab01350196f858cc40cf38ef09))
* **api:** add the latest bank date per account ([9006f15](https://github.com/MikePineda/monki-money/commit/9006f1549377c7d33813c83dd01e0d00712e12b4))
* **api:** add the OAuth tables for the MCP connector ([13a4c9a](https://github.com/MikePineda/monki-money/commit/13a4c9a6df3067ef3caba21e2c51adf21c11608f))
* **api:** an import scope on connections, separate from write ([8bac442](https://github.com/MikePineda/monki-money/commit/8bac442bc3d7cb25ecd8094faa6c648b6db7de3e))
* **api:** cap the tool calls the whole process runs and serve waiting grants in turn ([0ff8efa](https://github.com/MikePineda/monki-money/commit/0ff8efa573fe48dc2377ad581ee516bf6c2f1bd1))
* **api:** carry the merchant key on a transaction's detail ([c4aacff](https://github.com/MikePineda/monki-money/commit/c4aacff5c9bacfc692690725365139a6eaa7fea3))
* **api:** gate import tools and trace import batches ([35a8338](https://github.com/MikePineda/monki-money/commit/35a8338186c9b3165ac7de6d502b7760c3b46d27))
* **api:** gate MCP write tools on the write scope and an hourly cap ([5447818](https://github.com/MikePineda/monki-money/commit/5447818d38f8d3a0a49170f3517510f78d110f3b))
* **api:** import:nab --confirm-staged confirms a staged batch ([01e121d](https://github.com/MikePineda/monki-money/commit/01e121d3995f9e90834169d03efeff0f50824912))
* **api:** keep the MCP and OAuth routes in the Tuyau registry and the Bruno collection ([fc85ecd](https://github.com/MikePineda/monki-money/commit/fc85ecdf31702b30b19b4ec6818877686804632e))
* **api:** let the person switch on the write scope of an MCP connection ([4fe06c0](https://github.com/MikePineda/monki-money/commit/4fe06c0c768b8feb6efab8e8da3e7bf3fc7a24a1))
* **api:** match split line memos in the ledger search and mark the matched lines ([2245708](https://github.com/MikePineda/monki-money/commit/2245708d16e1f16e124fec373130aa24ba057740))
* **api:** say which assistant last changed a movement ([1447901](https://github.com/MikePineda/monki-money/commit/1447901c7eb27e66ae69fbafd7b497176b6994ef))
* **api:** serve the MCP connector behind an OAuth 2.1 authorization server ([1c85d53](https://github.com/MikePineda/monki-money/commit/1c85d5316bac5672ba48ce5c110113b054eb9ac7))
* **api:** serve the read-only MCP tools over the app's services ([0322fc8](https://github.com/MikePineda/monki-money/commit/0322fc81180169e210f318ca230520c19776367f))
* **api:** tell the assistant when and how it may write ([63af794](https://github.com/MikePineda/monki-money/commit/63af794f7830be44ae5e19fcdcaeec56efc59510))
* **api:** trace what an assistant adds or changes ([3b10dae](https://github.com/MikePineda/monki-money/commit/3b10dae28da74c5cc9bfe64be9541fee55fafff6))
* Eme on the install card and push icon, voice pass, food glyphs ([910c5dd](https://github.com/MikePineda/monki-money/commit/910c5dd11ee5a4b1d2c9cddbdec73c30b3f3e46d))
* **export:** include goal contributions in the household export ([47f0b10](https://github.com/MikePineda/monki-money/commit/47f0b10fdd680b9dc7c28507a264b6c89f484ce3))
* **i18n:** voice pass on the push texts and the reviewed web copy ([ce4381a](https://github.com/MikePineda/monki-money/commit/ce4381a514b41d0bfde81ee8b6e1b4aa7d12ec08))
* item search, item spend and merchant breakdown ([9659c8b](https://github.com/MikePineda/monki-money/commit/9659c8ba8575f27128c4dda847d5a621c46aa82a))
* linked holders in Settings, device last seen, goal reached switch, goal contributions export ([70ee6e0](https://github.com/MikePineda/monki-money/commit/70ee6e02fecb8627081f0745bed2ff70591ac5bc))
* MCP phase 2, an assistant can add and categorise ([ca217e7](https://github.com/MikePineda/monki-money/commit/ca217e71d8f00d97073fbb61bcb2205b4881a064))
* **mcp:** add get_item_spend and get_merchant_breakdown and show matched split lines ([641645b](https://github.com/MikePineda/monki-money/commit/641645be970f2b5194864b6e6368e8817c94c32b))
* **mcp:** add rule, recurring, summary and personal settings write tools ([7503337](https://github.com/MikePineda/monki-money/commit/75033372a7471e0e40cd7bf8b3f965aad36fa7c6))
* **mcp:** add, edit and reorder categories and category groups ([cff6c7e](https://github.com/MikePineda/monki-money/commit/cff6c7e57d96e5aa80adf749b071a2748e6bec21))
* **mcp:** add, edit and reorder goals and accounts ([46a64ce](https://github.com/MikePineda/monki-money/commit/46a64cef5aaa6b44912254d60cf1fd788451ac4f))
* **mcp:** edit ledger rows, splits, transfers, payslips and tags ([d2d55b2](https://github.com/MikePineda/monki-money/commit/d2d55b28a5c3505c1c8d343fd0d0773217d7e4d1))
* **mcp:** let an assistant create and edit everything a person can in the app ([f84948b](https://github.com/MikePineda/monki-money/commit/f84948b847609bd234a2bc5e2d2d8744f21963a2))
* **mcp:** run a bank import from the chat ([b35d5fc](https://github.com/MikePineda/monki-money/commit/b35d5fc383b17e286c04982ec120fc99340c49d3))
* **mcp:** say what writing allows now that an assistant can add and edit ([668d2e0](https://github.com/MikePineda/monki-money/commit/668d2e0621e602198abcee2ee855bf8bedf15825))
* **mcp:** trace assistant writes to any record, not only transactions ([45eb168](https://github.com/MikePineda/monki-money/commit/45eb1687e9bc86fa2593172e334ce8a7286370af))
* **push:** give the goal reached push its own switch ([12bbb37](https://github.com/MikePineda/monki-money/commit/12bbb3755968977495d32650a2b666882e45d37c))
* **push:** use Eme saying hello as the notification icon ([37892ab](https://github.com/MikePineda/monki-money/commit/37892abe26fc81e0ba63261b1ba4409e375ea3f5))
* read-only MCP connector (OAuth, /mcp, consent, connections) ([342a5e1](https://github.com/MikePineda/monki-money/commit/342a5e117de4b4170959055d32b9fb3300840c9d))
* **receipts:** offer pending holds and surcharged rows, report the bank's reach ([9d0d49b](https://github.com/MikePineda/monki-money/commit/9d0d49b68b12018c167dc6739aeba006e8128af6))
* **receipts:** say when the matching expense is already split ([77fbfb1](https://github.com/MikePineda/monki-money/commit/77fbfb1d44fda46e49fd6db4c7ab4a13f0f19590))
* run a bank import from the assistant (MCP import scope) ([37c7ce7](https://github.com/MikePineda/monki-money/commit/37c7ce7a6fbbfd3f6ed403500befee84c77dbcff))
* select all matching movements and a custom tag range ([8aed553](https://github.com/MikePineda/monki-money/commit/8aed55376a73c93fa99378090008b6a5c792229d))
* **shared:** add the receipt-onto rule shared by the web and the API ([e4777df](https://github.com/MikePineda/monki-money/commit/e4777df7d4a5a84e5dee5c4d0344e2083d48db1b))
* **tags:** custom date range for the period chip ([897e93a](https://github.com/MikePineda/monki-money/commit/897e93ab61ca14b9a9c55099a5f8304eb6d5ff6f))
* **transactions:** list the ids of every selectable match ([c9f6aad](https://github.com/MikePineda/monki-money/commit/c9f6aad64c8b49acaa173680ed43bec973abaceb))
* **transactions:** select all matching movements ([7ca2ede](https://github.com/MikePineda/monki-money/commit/7ca2edef12745fb20b863874c6ac27b3f75fa47f))
* **web:** add the connector consent screen and Settings &gt; Connections ([4164fc0](https://github.com/MikePineda/monki-money/commit/4164fc0bf501c487cc9dada1fa59e573e541eb46))
* **web:** add the merchant screen and the month's top merchants ([2e3bf8a](https://github.com/MikePineda/monki-money/commit/2e3bf8a81f453f8b88cb68d74194db6457fae973))
* **web:** an import switch on the consent screen and in Settings &gt; Connections ([3b1d602](https://github.com/MikePineda/monki-money/commit/3b1d602a08462461f77907a98b40dd298ab5cc9e))
* **web:** disclose that an importing assistant sees the bank text of each row ([3563055](https://github.com/MikePineda/monki-money/commit/35630558abbafd957bb7a7bb37061780a673825b))
* **web:** food glyphs and translated names in the category icon picker ([b969d3e](https://github.com/MikePineda/monki-money/commit/b969d3ec2a65f8d4605376f71de1d5f7bc1d2dcb))
* **web:** let the consent screen allow adding and categorising ([ba45ab2](https://github.com/MikePineda/monki-money/commit/ba45ab2489e903b4246b231d62bc6ce162b4f4f8))
* **web:** list linked holders in Settings &gt; Rules and forget an account ([f577c73](https://github.com/MikePineda/monki-money/commit/f577c7391edbd43abd5cf68e677a208b6c1d0e18))
* **web:** say which assistant added a movement in its detail ([37d9c2c](https://github.com/MikePineda/monki-money/commit/37d9c2c1144b0eb186f10a2e4f895b75d00284f4))
* **web:** say which movement blocks a refused import transfer ([072042a](https://github.com/MikePineda/monki-money/commit/072042a01b0853a1b9424e72704e03823e5342de))
* **web:** show Eme on the install card when the Month has no other ([3a2f5a5](https://github.com/MikePineda/monki-money/commit/3a2f5a5ee4aedb4edc2d264a5e58d300fbff8d17))
* **web:** show matched receipt lines and their total in the transactions search ([3b52d7b](https://github.com/MikePineda/monki-money/commit/3b52d7ba2afd98d778204fd64b18e01c02107326))
* **web:** show the host of any connection that is not Claude ([9ecc17a](https://github.com/MikePineda/monki-money/commit/9ecc17a1ab2dd21d829e3c53e6aeac9f0c65b622))
* **web:** show when each push device was last seen ([fa9dba6](https://github.com/MikePineda/monki-money/commit/fa9dba6548f6c27ce46dbc243ca1c9c02a83a139))
* **web:** show which assistant last changed a movement ([83ab81f](https://github.com/MikePineda/monki-money/commit/83ab81f181bf7ab43c9012d3eb8ec000690f5a67))
* **web:** switch adding and categorising per connection in Settings ([44e3cbb](https://github.com/MikePineda/monki-money/commit/44e3cbb427631ce6c6acf55fae510d0f44d7874f))
* **web:** switch for the goal reached push in Settings ([8e3eeab](https://github.com/MikePineda/monki-money/commit/8e3eeabb9258b4ee1b26e7c8195a5c656130fedc))
* **web:** write linked holder names in capitals, as the bank does ([bc7eb30](https://github.com/MikePineda/monki-money/commit/bc7eb302220ce10aee94f36a8abd158640fafb33))


### Fixed

* **api:** a bank reference on one side only never proves a pairing ([48adfac](https://github.com/MikePineda/monki-money/commit/48adfacef32de91f8959bb178353ddcfc596a9b6))
* **api:** a confirm never files a transfer beside its filed other side ([e650786](https://github.com/MikePineda/monki-money/commit/e6507865c46a6189d0dc9cac1203cb0fbbea5d1a))
* **api:** a credit from a third account no longer blocks an equal debit ([194f8fd](https://github.com/MikePineda/monki-money/commit/194f8fd3ebb8884835a49443b44246290fc58690))
* **api:** a debit also asks when its credit's row matched an expense ([6ffb699](https://github.com/MikePineda/monki-money/commit/6ffb6990e36db45c0d420eaa312d0e7ffa0cce24))
* **api:** a debit asks when another row left its savings credit over ([2a9b6b2](https://github.com/MikePineda/monki-money/commit/2a9b6b2168454a3d57c40b960f9bee5aca97a0d5))
* **api:** a late savings credit is never filed as a second transfer ([29d0257](https://github.com/MikePineda/monki-money/commit/29d02570ba6430b18c15df6d1d2080d9e3b2c2a2))
* **api:** a late transfer leg never takes another row's match ([d02522e](https://github.com/MikePineda/monki-money/commit/d02522e830aa88079d8c3e5c59f08c49fddd0102))
* **api:** a moved rule a person files under a third account settles there ([8c04012](https://github.com/MikePineda/monki-money/commit/8c04012ea6d19c5007f5d83c3d9ce8a35bba6d13))
* **api:** an old transfer leg never makes a typed expense file twice ([22337e7](https://github.com/MikePineda/monki-money/commit/22337e7e08a63ec593554b2beb467df3959de023))
* **api:** confirming one batch never answers what the other still asks ([fa738ca](https://github.com/MikePineda/monki-money/commit/fa738ca47147b91793edc81ad90fc3f3032ca557))
* **api:** count an MCP write against the cap only once it gets a slot ([2447f06](https://github.com/MikePineda/monki-money/commit/2447f06be9558d10ec4fae0bb759d5e0ff6afe17))
* **api:** count unapproved clients in a way the web compiler accepts ([03030e8](https://github.com/MikePineda/monki-money/commit/03030e8a412cebdee611ac801dcf2e6316765596))
* **api:** cut the assistant trace's connection name to 200 characters ([a4d5f90](https://github.com/MikePineda/monki-money/commit/a4d5f90c004c20f2867d21bc7465298b362e5235))
* **api:** equal transfers crossed in one upload no longer get stuck ([51a080d](https://github.com/MikePineda/monki-money/commit/51a080d290c4f5dff5c7161697d90e221b079fdf))
* **api:** find a split expense as a duplicate in add_transaction ([9cb700a](https://github.com/MikePineda/monki-money/commit/9cb700a4c20b4b67ee3d158622f91a3c8cc3977b))
* **api:** import:nab --confirm-staged acts as the member who uploaded the batch ([ee31517](https://github.com/MikePineda/monki-money/commit/ee315175b85a37a56fce98964be1cd516a9b77a5))
* **api:** imports pair transfer legs only on bank proof or a person's decision ([57dfde2](https://github.com/MikePineda/monki-money/commit/57dfde24e692f73d2cdf029afc81683895aeaa31))
* **api:** keep the MCP tool cap below the database pool ([397063a](https://github.com/MikePineda/monki-money/commit/397063a824ea3c7e5cf2dca8fa6084541bcff88d))
* **api:** lock bulk-tagged rows and their transfer legs in id order ([5162602](https://github.com/MikePineda/monki-money/commit/5162602014bdd1843b3523fe7ae4a75233fa387d))
* **api:** make a one-line save_receipt retry a no-op ([c52dc06](https://github.com/MikePineda/monki-money/commit/c52dc0674eb9a3c44b2c642c4427302cec973ef2))
* **api:** never echo an overlong state back to the client ([b307473](https://github.com/MikePineda/monki-money/commit/b3074733d348d86dc8bb6289af27ff7c56ccf9cc))
* **api:** never fail a client registration over its eviction housekeeping ([ed85af9](https://github.com/MikePineda/monki-money/commit/ed85af97bd87bec49006ffbbe6ebdc5d806a75cb))
* **api:** read the write permission again when an MCP write commits ([cb34618](https://github.com/MikePineda/monki-money/commit/cb34618fd3595b91666fe0ac27044218e7c4e956))
* **api:** refuse a reused clientId and an empty currency in the MCP tools ([1d33e31](https://github.com/MikePineda/monki-money/commit/1d33e310d26b3ae8a1e824891ba5b296a9f1a03c))
* **api:** send the authorize redirects without the request's query string ([1907b99](https://github.com/MikePineda/monki-money/commit/1907b99ffc6c7bdecfbbee1fc38bc5524c3f38bf))
* **api:** tell a retry apart from a new purchase in the reused key error ([5cc5853](https://github.com/MikePineda/monki-money/commit/5cc5853a74c7dfc04d296b4142079d45f7305ffb))
* **api:** the leg the bank reference proves wins over an unproven one ([0050a99](https://github.com/MikePineda/monki-money/commit/0050a99ec86e20c5e25533b5c74dd2fd3b7aa90a))
* **api:** two accounts of one upload pair only on bank proof ([4967936](https://github.com/MikePineda/monki-money/commit/496793672b18a205ec0eb7b47c31d080a439ae48))
* **docker:** copy the API workspace's nested node_modules into the image ([ec289f8](https://github.com/MikePineda/monki-money/commit/ec289f8a701dd89269eedaaa1529c658ae3cb29e))
* **e2e:** generate the screenshot VAPID key at run time ([09e9bb8](https://github.com/MikePineda/monki-money/commit/09e9bb80c411da6e2be1febe3b5ad00de4f69184))
* **imports:** lock the rows the MCP confirm checks its state token against ([c7f0a43](https://github.com/MikePineda/monki-money/commit/c7f0a43a89a3342adcd0264d26432d020c29867e))
* **mcp:** roll back an update_recurring call that changes nothing ([4c469a6](https://github.com/MikePineda/monki-money/commit/4c469a6fcec62de3e09d31138cb45938cd6d08de))
* **receipts:** offer pending holds and surcharged rows, say why nothing matched ([3bdbb12](https://github.com/MikePineda/monki-money/commit/3bdbb12a4e81e71dbe817d024914f19e77218faa))
* **reports:** keep bank text out of the item and merchant tools, bound their window ([9d3556c](https://github.com/MikePineda/monki-money/commit/9d3556c0bcb9c605106ea60372535833134c2c17))
* **scan:** offer pending holds and surcharged rows, say why nothing matched ([a0a7ca5](https://github.com/MikePineda/monki-money/commit/a0a7ca5f9e7d384b6031f32c7db0f779bb06e3b4))
* **scan:** warn about a receipt already applied and keep the target and the hold's flag ([1fdf269](https://github.com/MikePineda/monki-money/commit/1fdf269d551307eee4192a56ba673eafd62dbaa9))
* **web:** keep the write switch and the consent copy true to what is saved ([fc1b4c4](https://github.com/MikePineda/monki-money/commit/fc1b4c414e5f0f8891d57f7aee1061d99611198b))
* **web:** satisfy lint for the merchant key reset and the matched label ([487412c](https://github.com/MikePineda/monki-money/commit/487412cfc234c72206afedfbea8213d9fce3dfd3))
* **web:** say exactly what an assistant may change, and fit both answers on screen ([2f6d21b](https://github.com/MikePineda/monki-money/commit/2f6d21bcd6d6de813d4b5768f2cbe45dbc91a732))
* **web:** say what a connected assistant really receives ([de512db](https://github.com/MikePineda/monki-money/commit/de512dbf2f031352dde8ddcddadd6c01fbd73a9d))


### Security

* **api:** bound what anonymous OAuth callers can make the database keep ([17b5c2a](https://github.com/MikePineda/monki-money/commit/17b5c2a02e4f57fef27c5bda7eb24540ea8ed1f7))
* **api:** check an authorization code before spending it ([c6a90b7](https://github.com/MikePineda/monki-money/commit/c6a90b75c6f4b50c25dd12541e17faef120785b2))
* **api:** fix the findings of the MCP connector's review ([4c6c3a0](https://github.com/MikePineda/monki-money/commit/4c6c3a05aa78e1d258062cef9c416725031ec562))
* **api:** keep OAuth tokens, codes and request ids out of the logs ([5ff2605](https://github.com/MikePineda/monki-money/commit/5ff26053d71253f066036719836dded16b1bbc36))
* **api:** key per-IP OAuth and MCP throttles on an IPv6 client's /64 ([d84bcd3](https://github.com/MikePineda/monki-money/commit/d84bcd35396b37597a74d90e6e64211a033c280b))
* **api:** name an unknown OAuth client by its redirect host, not its chosen name ([c7d8680](https://github.com/MikePineda/monki-money/commit/c7d8680e746301ee18ffbd2344fda339b0972598))
* **api:** pin the routes that run without session or CSRF ([e6aec22](https://github.com/MikePineda/monki-money/commit/e6aec22c740b9d39d86a9c74a9defab313dc5138))
* **api:** send no-store on every OAuth approve, deny, register, token and revoke response ([383a25b](https://github.com/MikePineda/monki-money/commit/383a25bc34bd496c19c102fa6f608c7566fea910))
* **mcp:** show import rows' bank text only to grants with the import scope ([1a6f152](https://github.com/MikePineda/monki-money/commit/1a6f152c3addf7bc7f4a0d5bf7cd0aefb8392fc7))


### Changed

* **api:** keep the OAuth tables in one migration ([cf01428](https://github.com/MikePineda/monki-money/commit/cf01428b8aa0aaeda3989877192ed0cde2e49b64))
* **api:** let bulk edits and create take tool options ([33cb7f6](https://github.com/MikePineda/monki-money/commit/33cb7f6198de087727ede6925703ed2b8a52beef))
* **api:** let TransactionService.update run inside a caller's transaction ([41aff47](https://github.com/MikePineda/monki-money/commit/41aff4700ca6f545856cb25c102824fc01be2556))
* **api:** read a page of the ledger for a reader through TransactionPages ([9a96290](https://github.com/MikePineda/monki-money/commit/9a96290f3e8b8af4286ee5f6b79616190264779a))
* **api:** share the household context rules through one resolver ([0612e59](https://github.com/MikePineda/monki-money/commit/0612e59cf6df5f0146167cfe76d5b1c8c87cb737))
* **api:** take the split line and memo limits from @monkimoney/shared ([3a915b3](https://github.com/MikePineda/monki-money/commit/3a915b381937407b7bbcaa78b629f7228a4a8f1e))
* **web:** drop the unused HouseholdApi.members call ([8ae85da](https://github.com/MikePineda/monki-money/commit/8ae85da295cc516179c9883ebe35ec67b154c061))
* **web:** run the receipt-onto rule from @monkimoney/shared ([bea7819](https://github.com/MikePineda/monki-money/commit/bea78193765d90b0fa917179678ef7adfd1139a2))


### Dependencies

* **api:** add the MCP server SDK and a principal-scoped server factory stub ([e99fd71](https://github.com/MikePineda/monki-money/commit/e99fd71551824c4a85498728e09eec20d42165a1))
* **deps:** Angular 22.3.3 with one @angular/core, and the open security alerts ([59d4681](https://github.com/MikePineda/monki-money/commit/59d4681f7b6c5c4f56a751caf52b4effb66427ac))
* **deps:** bump the Angular group to 22.3.3 with a single @angular/core ([b713a5b](https://github.com/MikePineda/monki-money/commit/b713a5b01536fa5b94e6a214a432243bb86a3ba1))
* **deps:** Bump the tooling group across 1 directory with 16 updates ([#80](https://github.com/MikePineda/monki-money/issues/80)) ([c93d0c7](https://github.com/MikePineda/monki-money/commit/c93d0c70d5cbdb612b4ccceba87167a8a8b1c3ce))
* **deps:** override glob to 14.0.6 under transloco-keys-manager ([ba35c92](https://github.com/MikePineda/monki-money/commit/ba35c924a875e7de659db1974dd6348009ebe148))
* **web:** raise the initial bundle warning to 360 kB ([8900157](https://github.com/MikePineda/monki-money/commit/89001578fb5ae45f1bd71fa31d140ea5e13fa70c))

## [0.6.0](https://github.com/MikePineda/monki-money/compare/v0.5.1...v0.6.0) (2026-12-06)


### Added

* **api:** apply a scanned receipt to an existing transaction ([b7ca12a](https://github.com/MikePineda/monki-money/commit/b7ca12a56c3030b8025e3d6a08b2401f50a8ef89))
* break down a bank transaction with its receipt ([7bf9d5e](https://github.com/MikePineda/monki-money/commit/7bf9d5e0f29093e0eecf01cc1f21c7a81021fb1e))
* **web:** add the mascot primitive with provisional art ([71b7fed](https://github.com/MikePineda/monki-money/commit/71b7fed9af3f6e465d6be3e538c17a150cd7cd5d))
* **web:** apply a scanned receipt to a transaction already in the ledger ([a88a143](https://github.com/MikePineda/monki-money/commit/a88a143d67ae52e568ed7b5d6d5872dc5295f147))
* **web:** draw Eme and give the app its mark with eyes ([7f1a3ed](https://github.com/MikePineda/monki-money/commit/7f1a3edb5225a9d12d691fe385e326702a8a0a03))
* **web:** Eme on the app's key moments, with its art and the brand mark ([5560fb9](https://github.com/MikePineda/monki-money/commit/5560fb98dee3292f710c855b25202fcda20561a7))
* **web:** offer a dismissible install card on the Month view ([a24c9c3](https://github.com/MikePineda/monki-money/commit/a24c9c37535f88e8200a85beed622eb88f8d86fb))
* **web:** point wallets with unexplained payouts to their payslips ([348796d](https://github.com/MikePineda/monki-money/commit/348796d9aa4ca544695d5ca2fe6fc42b6689bf23))
* **web:** put Eme on the app's key moments ([59d3087](https://github.com/MikePineda/monki-money/commit/59d3087a9f3da3a0069fa668a14391e24646ef67))
* **web:** show Eme at 96 on sign-up so the form keeps its button in view ([11fc27a](https://github.com/MikePineda/monki-money/commit/11fc27afc4391c03755b11ea8141e1b13964fa07))
* **web:** UX polish before daily use ([929d935](https://github.com/MikePineda/monki-money/commit/929d9350ec41a74abe1377e0a30b624260614d27))


### Fixed

* **api:** one set of split rules for PATCH and PUT, money fields untouched ([339f6a1](https://github.com/MikePineda/monki-money/commit/339f6a1dc0f0f4a6b8dfbf218bbfe6f87494c533))
* **api:** receipt matches skip pending holds and other currencies ([f83e4da](https://github.com/MikePineda/monki-money/commit/f83e4da59b75e47ab94410c87ec14278725a2e90))
* **web:** end the month strip at the current month ([2bb2a91](https://github.com/MikePineda/monki-money/commit/2bb2a9161dd97d145d5f00177d0e6ea9198a08bf))
* **web:** give 36px controls and inline auth links a 44px hit area ([7765312](https://github.com/MikePineda/monki-money/commit/7765312c4c977d24f9cb9e39cb0a94a8a112b174))
* **web:** match lookup waits at most 3 s and asks in the receipt's currency ([e236449](https://github.com/MikePineda/monki-money/commit/e236449d2aa5fd5a59742094c5e1ddf3926d74c1))
* **web:** no "Scan receipt" on a pending hold or with unsaved edits ([7b28b32](https://github.com/MikePineda/monki-money/commit/7b28b32915526eada8c13423d793bb03a007f31e))
* **web:** receipt review refuses another currency and a row split meanwhile ([f1d8571](https://github.com/MikePineda/monki-money/commit/f1d85718a0b318f7ef540e7bd871e620fa554505))
* **web:** tell a server error apart from no connection on load errors ([b5434b3](https://github.com/MikePineda/monki-money/commit/b5434b34762a81725b9e942f03b2cd3333353645))


### Security

* **deps:** raise nodemailer to 10.6.3, minimatch and cross-spawn ([606ca34](https://github.com/MikePineda/monki-money/commit/606ca3417ef3afeaaacb7dc4338bc45ca237815e))


### Changed

* **web:** load the onboarding status in the guards on first use ([60a4067](https://github.com/MikePineda/monki-money/commit/60a4067b7011a1e5eef02b30c47e206c4994d74a))


### Dependencies

* **deps:** Bump fast-uri from 3.1.8 to 3.1.9 ([6e89910](https://github.com/MikePineda/monki-money/commit/6e89910c4497c8140f3a429010da9aac914df5ac))
* **deps:** Bump fast-uri from 3.1.8 to 3.1.9 ([931e50b](https://github.com/MikePineda/monki-money/commit/931e50bbb358c31205ec6ff8beb98a72dd03af73))
* **deps:** bump the adonisjs group ([4ade6d1](https://github.com/MikePineda/monki-money/commit/4ade6d1514e2c1249e1c719ad0e9706ff9aa089b))
* **deps:** bump the angular group to 22.3 ([bb7e22b](https://github.com/MikePineda/monki-money/commit/bb7e22b61b8180b9054a34b79be3ed9f69711e6e))
* **deps:** bump the tooling group ([b75982b](https://github.com/MikePineda/monki-money/commit/b75982b20433c1ca8d180de4f6fbabb6de65c1a4))
* **deps:** Bump undici ([343b488](https://github.com/MikePineda/monki-money/commit/343b4886a6a334e5d5eb171aa086b6db1170984b))
* **deps:** Bump undici ([77b2169](https://github.com/MikePineda/monki-money/commit/77b21698dcaf23da2be51770ff08fdbfb67616bf))
* **deps:** Bump vite and @angular/build ([6e43277](https://github.com/MikePineda/monki-money/commit/6e43277eecbf4aabccdf50f3e5116975c695f0dd))
* **deps:** Bump vite and @angular/build ([8f29b7d](https://github.com/MikePineda/monki-money/commit/8f29b7d99908d87ef41b7d8d03871ca901e9bd51))
* **deps:** land the tooling, Angular and AdonisJS groups with their fixes ([b2cfa08](https://github.com/MikePineda/monki-money/commit/b2cfa080ab9045e12660e41c4ebe155c436698ac))

## [0.5.1](https://github.com/MikePineda/monki-money/compare/v0.5.0...v0.5.1) (2026-11-01)


### Dependencies

* **deps:** Bump the angular group with 3 updates ([#41](https://github.com/MikePineda/monki-money/issues/41)) ([9f15241](https://github.com/MikePineda/monki-money/commit/9f152410c1a1892748158d0f71228dd4fda1a785))

## [0.5.0](https://github.com/MikePineda/monki-money/compare/v0.4.2...v0.5.0) (2026-11-01)


### Added

* "you reached your goal" push and a contributions log for goals without an account ([2e14a82](https://github.com/MikePineda/monki-money/commit/2e14a82b0bd8a54c3a1cc59888923cb564f47473))
* **api:** add node ace push:rotate-keys ([a7cbed9](https://github.com/MikePineda/monki-money/commit/a7cbed9ef0c35d6fa8e8204f7f20abd77cfc52ce))
* **api:** announce a summary a partner generates once the month ended ([d85f839](https://github.com/MikePineda/monki-money/commit/d85f839a721751cb8e1086b6c8955a2eca5ace99))
* **api:** detect several recurring items per merchant and yearly bills seen twice ([08b7a18](https://github.com/MikePineda/monki-money/commit/08b7a182887ed610d8ea25596d06a64d41b0a743))
* **api:** drop a push subscription after ten failed sends in a row ([67d3b2b](https://github.com/MikePineda/monki-money/commit/67d3b2b38dcd1300d5f5a48d40ed8f12bec847f0))
* **api:** let a push subscription be detached from any household ([7bdc7c1](https://github.com/MikePineda/monki-money/commit/7bdc7c18d31f8104ec58d175c6f1f29c0be76e29))
* **api:** link an item typed by hand to the bank merchant a person picks ([f884c5a](https://github.com/MikePineda/monki-money/commit/f884c5a4c1780db5ee116220a1fb83ca80682f7f))
* **api:** list and remove a person's push devices by id ([0ab0c9d](https://github.com/MikePineda/monki-money/commit/0ab0c9d1f32b1730a6d954a1cec523f5298cd007))
* **api:** match recurring payments by amount and by the merchant a typed name names ([c379c92](https://github.com/MikePineda/monki-money/commit/c379c923322b67793fc4d9981d8cb5a1ef93c188))
* **api:** move push subscriptions with their person on join and leave ([a6fbb4e](https://github.com/MikePineda/monki-money/commit/a6fbb4e44056643db87bdfcd1ce8596f4719fcb1))
* **api:** rename, merge and bulk-edit tags, filter by source, mask private payslip memos ([d80c2bc](https://github.com/MikePineda/monki-money/commit/d80c2bc19f499c92755b4663ad06a02a66aca90e))
* **api:** send the daily reminder only on the weekdays the person chose ([5199fc9](https://github.com/MikePineda/monki-money/commit/5199fc952ecea8124484ea6f4e638de7c877c120))
* archived CSVs die with their account, push last_seen_at, linked holders read, forget and export ([7447f76](https://github.com/MikePineda/monki-money/commit/7447f76d3a7bddbba80db8367486de18860478e6))
* **goals:** contributions log for goals without an account ([f543991](https://github.com/MikePineda/monki-money/commit/f54399190e54c9985faced48629eea32940659cd))
* **goals:** push both members once when a goal reaches its target ([c02c5cf](https://github.com/MikePineda/monki-money/commit/c02c5cf9a7a415f883cf466d6399882ae1a2ac52))
* **household:** list and forget linked holders, and export them ([832d16a](https://github.com/MikePineda/monki-money/commit/832d16ab8de124d1bfc640749e129f185b288d95))
* **imports:** delete archived CSVs with their account and sweep orphans ([424eeff](https://github.com/MikePineda/monki-money/commit/424eeff55441d611358e3de155e2d97807c41d1c))
* **imports:** keep a set of accounts per NAB linked holder ([99cc6fc](https://github.com/MikePineda/monki-money/commit/99cc6fcd232b85fd8185f63c733d2e154e39e3d5))
* **insights:** catch up a missed scheduled summary through the 4th ([dddd770](https://github.com/MikePineda/monki-money/commit/dddd7700041498a6fcc7ae01beb3aa45450bc3cd))
* **insights:** compare the month in progress with the same days of the last one ([b440a99](https://github.com/MikePineda/monki-money/commit/b440a99ce8a3aa96fd41a3e7561302a18b7d22e8))
* **push:** stamp last_seen_at on every device registration ([9505420](https://github.com/MikePineda/monki-money/commit/950542039ee1399e630683bf37782b5c6d52cb53))
* record household onboarding server-side, prune scheduler runs and let members leave during deletion ([#34](https://github.com/MikePineda/monki-money/issues/34)) ([f5fdd70](https://github.com/MikePineda/monki-money/commit/f5fdd70e3bc3d227ce689df351b43fd4ee0e3063))
* rename and merge tags, bulk tag in Movements, tag period chip, payslip rows in the sheet, payslip memo masked ([74a1b1d](https://github.com/MikePineda/monki-money/commit/74a1b1df6438c61ec3d026f56086963ba874a006))
* **shared:** add reminder weekdays to the notification settings ([9d5c5f5](https://github.com/MikePineda/monki-money/commit/9d5c5f5a83bdda4e4fd7f948a545cc88ee33e31a))
* **web:** a member can leave a household scheduled for deletion ([304a4de](https://github.com/MikePineda/monki-money/commit/304a4de77c83b031f3d493e8c6ccbd33aca08158))
* **web:** candidate accounts of an unclear transfer as quick picks ([a5e98b8](https://github.com/MikePineda/monki-money/commit/a5e98b816960a6ac7570a19ded60df2aeb6f35ed))
* **web:** contributions on the detail of a goal without an account ([8e835d0](https://github.com/MikePineda/monki-money/commit/8e835d0fefd9a743041560c37aa9ff516ec2bd13))
* **web:** delete recurring items and show past months' bills ([720c466](https://github.com/MikePineda/monki-money/commit/720c4668ea484ade4091ecebc3eff1c3a2f61752))
* **web:** leave a household pending deletion, password reveal toggle, household card from the session, candidate accounts in import review ([61aa384](https://github.com/MikePineda/monki-money/commit/61aa38410080f1076df1e0a50560917286b61669))
* **web:** list push devices and pick the reminder weekdays in Settings ([32575c1](https://github.com/MikePineda/monki-money/commit/32575c1b7540e1b9f41129c6bd189362ec43aeaf))
* **web:** outbox schema 3 with receipt lines and a reader that keeps what it cannot read ([de19fa7](https://github.com/MikePineda/monki-money/commit/de19fa7e56f1ef863772c429b1c55f7a4e9b5bb2))
* **web:** quick add ranks from the last suggestions kept on the device at an offline cold start ([b7b4476](https://github.com/MikePineda/monki-money/commit/b7b44760ecf2dbdc084bf5ca8ca80e3b50fa71c9))
* **web:** rank outbox entries that sync while quick add is open ([f80d539](https://github.com/MikePineda/monki-money/commit/f80d53909ce10274ac2410617c47a3f3c712c670))
* **web:** receipts save offline through the outbox, tolerant outbox reader, cached suggestions, MonthStore.invalidateAll and insight re-check ([7ed974b](https://github.com/MikePineda/monki-money/commit/7ed974b1146b025aaf8151889806f4a008321df6))
* **web:** reload every month after a rule is applied to history or an import is confirmed ([033272f](https://github.com/MikePineda/monki-money/commit/033272f0799081ec09968b9c3382a50297d2c0da))
* **web:** show/hide toggle on every password field ([7f1baa4](https://github.com/MikePineda/monki-money/commit/7f1baa40df1696a0d1f4cb36f77c0d1f84f2b372))
* **web:** start offline on the last session and household directory ([9408cac](https://github.com/MikePineda/monki-money/commit/9408cac6278445ac2e7ac738090b4dba3bfb1218))
* **web:** tag rename and period, bulk tags in Movements, payslip rows in the sheet ([1f5cdd4](https://github.com/MikePineda/monki-money/commit/1f5cdd478bad94870f78e31063f2bc197bb488be))
* **web:** tag transfers from quick add, also offline ([032db8f](https://github.com/MikePineda/monki-money/commit/032db8fe2fc3f5bfcd7b3004077f87ed28d6d0d0))
* **web:** the Month view re-checks its AI summary in the foreground and on re-entry ([79ecf05](https://github.com/MikePineda/monki-money/commit/79ecf05960d85797a10d04173d44e654de1c7552))
* **web:** the receipt scanner saves offline through the outbox ([33f9116](https://github.com/MikePineda/monki-money/commit/33f91166fca0428c4e3a0304b3b1ae302dbfe858))
* **web:** warn about queued entries on every logout, not just More's ([bad28ac](https://github.com/MikePineda/monki-money/commit/bad28ac2df9143f8939f4607e11d4007c3bc5f9d))


### Fixed

* **imports:** end a NAB holder typed after an upper-case memo at a known holder ([c7cc1cd](https://github.com/MikePineda/monki-money/commit/c7cc1cdf230b37ba25cbc80f434d4fe93739ab8e))
* **imports:** send transfer candidates only when a holder has several accounts ([584d7c0](https://github.com/MikePineda/monki-money/commit/584d7c0a2929671870a037bbe87cf0fae0579545))
* **web:** drop category and account answers that land after a logout ([42feff0](https://github.com/MikePineda/monki-money/commit/42feff0f959bdf9fbcd04e2363db818fc0c0ad84))
* **web:** keep More's logout warning single and stub the household in specs ([c65fc1f](https://github.com/MikePineda/monki-money/commit/c65fc1f16ff78b569621627fc4d9e12ac53006bf))
* **web:** key the kept directory on the session's me signal ([ba5f570](https://github.com/MikePineda/monki-money/commit/ba5f570965b0f1fc97aad40d516cd89032ac7842))


### Changed

* **web:** the household card reads its members from the session ([d416c52](https://github.com/MikePineda/monki-money/commit/d416c528276fa4a13cf575b3a37a14916d14ebfe))

## [0.4.2](https://github.com/MikePineda/monki-money/compare/v0.4.1...v0.4.2) (2026-10-21)


### Dependencies

* **deps-dev:** Bump the angular group across 1 directory with 2 updates ([#28](https://github.com/MikePineda/monki-money/issues/28)) ([2618a10](https://github.com/MikePineda/monki-money/commit/2618a10504ebb8ffb0c4b6033cff8b9812b6723a))
* **deps:** Bump the tooling group across 1 directory with 9 updates ([#32](https://github.com/MikePineda/monki-money/issues/32)) ([59af930](https://github.com/MikePineda/monki-money/commit/59af93009c145cc646bd23cfc323bdc348ae1a86))

## [0.4.1](https://github.com/MikePineda/monki-money/compare/v0.4.0...v0.4.1) (2026-10-16)


### Fixed

* honest month-to-date comparison, device language, import transfer labels, accounts error state ([#26](https://github.com/MikePineda/monki-money/issues/26)) ([7da30d6](https://github.com/MikePineda/monki-money/commit/7da30d620cda9ee1a07af082951c3cc85d64758b))

## [0.4.0](https://github.com/MikePineda/monki-money/compare/v0.3.0...v0.4.0) (2026-10-16)


### Added

* complete household export, ownership transfer and the leaving-member rule ([#21](https://github.com/MikePineda/monki-money/issues/21)) ([758280e](https://github.com/MikePineda/monki-money/commit/758280e7f736c5442516ae35a7c5c2d655b7b340))
* fewer Month calls, richer /auth/me, transfers by id, joint filter, server suggestions ([#23](https://github.com/MikePineda/monki-money/issues/23)) ([8a80eb7](https://github.com/MikePineda/monki-money/commit/8a80eb72e8071c644715fbc5d6a4fe91904d56ac))
* web push for the monthly summary and an opt-in daily reminder ([#24](https://github.com/MikePineda/monki-money/issues/24)) ([5a2d521](https://github.com/MikePineda/monki-money/commit/5a2d5214ee0095818849735cba9f63144cc1b908))

## [0.3.0](https://github.com/MikePineda/monki-money/compare/v0.2.0...v0.3.0) (2026-10-16)


### Added

* **api:** generate the monthly insight on the 1st with an in-process scheduler ([#16](https://github.com/MikePineda/monki-money/issues/16)) ([09564c6](https://github.com/MikePineda/monki-money/commit/09564c6c006c806f27b099d3a663bf4faeabeb46))
* **api:** resolve NAB transfers with a free memo to the linked account ([#7](https://github.com/MikePineda/monki-money/issues/7)) ([26c8beb](https://github.com/MikePineda/monki-money/commit/26c8beb7a0ca45003d68cf50f2ce5f177efa7d81))
* goal projections inline, month-end history and reached goals ([#19](https://github.com/MikePineda/monki-money/issues/19)) ([85dafd3](https://github.com/MikePineda/monki-money/commit/85dafd34868c86badfb54a7b90d65759e85eca90))
* import review polish (classify state, duplicates, bulk undo) ([#18](https://github.com/MikePineda/monki-money/issues/18)) ([5ef07ce](https://github.com/MikePineda/monki-money/commit/5ef07cef211fc5956b80f96e981fa8111f095f61))
* payslips with gross income and deductions linked to the bank transfer ([#12](https://github.com/MikePineda/monki-money/issues/12)) ([33083e2](https://github.com/MikePineda/monki-money/commit/33083e2b16dfdfa251f09aaa1b38f3b96efa25b4))
* recurring payments and the committed part of the month ([#15](https://github.com/MikePineda/monki-money/issues/15)) ([27c3ba2](https://github.com/MikePineda/monki-money/commit/27c3ba283749da5e8e3a9baeed95d1be4bbcafbc))
* tag filter and per-tag totals ([#14](https://github.com/MikePineda/monki-money/issues/14)) ([c4b10ba](https://github.com/MikePineda/monki-money/commit/c4b10ba238043836562f90f128ffbdc17dc403a9))
* **web:** create and edit merchant rules, show account balances and opening balance ([#11](https://github.com/MikePineda/monki-money/issues/11)) ([a7f036a](https://github.com/MikePineda/monki-money/commit/a7f036a5ceb6a3c1652a9c1a8df9ae2c97f98460))
* **web:** receipt scanner and offline outbox polish ([#20](https://github.com/MikePineda/monki-money/issues/20)) ([b7189f3](https://github.com/MikePineda/monki-money/commit/b7189f3fff1df1a5438ec2709597ec543f0bfa11))


### Fixed

* **api:** return rule counters on create and keep bank-default rules locked ([#13](https://github.com/MikePineda/monki-money/issues/13)) ([1caf80c](https://github.com/MikePineda/monki-money/commit/1caf80cf232a7c78501af57b70d57504955fe1dc))
* **web:** keep the initial bundle under budget and harden flaky tests ([#8](https://github.com/MikePineda/monki-money/issues/8)) ([2294dac](https://github.com/MikePineda/monki-money/commit/2294dacb2cc4fa6b356186c5bd5f57f13f0fb61d))
* **web:** review guessed transfer accounts and accept them in bulk ([#10](https://github.com/MikePineda/monki-money/issues/10)) ([3d5d240](https://github.com/MikePineda/monki-money/commit/3d5d24015e85e1e8745e29fcc42e9ba656aad5f9))
* **web:** show confirmed import rows as done and isolate the blocking ones ([#4](https://github.com/MikePineda/monki-money/issues/4)) ([37be9ef](https://github.com/MikePineda/monki-money/commit/37be9efa00bf04283f5531cefe6d1c2d006a5150))


### Dependencies

* **e2e:** give every E2E run its own stack slot ([#9](https://github.com/MikePineda/monki-money/issues/9)) ([536afc8](https://github.com/MikePineda/monki-money/commit/536afc857fd25879755b14d37c81c49bd65f11f6))

## [0.2.0](https://github.com/MikePineda/monki-money/compare/v0.1.0...v0.2.0) (2026-10-16)


### Added

* **api:** add an object storage abstraction for direct uploads ([7722ef3](https://github.com/MikePineda/monki-money/commit/7722ef386d3b90e10da65dbd3e40299ca734f215))
* **api:** add auth, household, accounts and categories endpoints ([838779e](https://github.com/MikePineda/monki-money/commit/838779e5fb1c5f42fed5049bb8c69e0314af838e))
* **api:** add LLM-written monthly insights ([6a1f162](https://github.com/MikePineda/monki-money/commit/6a1f1626d00114f44801d588cdf75163ca0ae2be))
* **api:** add savings goals and monthly insights tables ([663cfde](https://github.com/MikePineda/monki-money/commit/663cfdec9b00e6a8ce6fd77c0a4fc9a37fb7ec97))
* **api:** add savings goals endpoints with projection ([eaae6d2](https://github.com/MikePineda/monki-money/commit/eaae6d2147fa143e716b2c3f1ae444bbc28944e9))
* **api:** add storage:configure for upload CORS and receipt expiry ([f1b892b](https://github.com/MikePineda/monki-money/commit/f1b892b151f9e85e939aa6c63838f97f85e2d00f))
* **api:** add the import batches, rows and merchant rules with their services ([6cb247a](https://github.com/MikePineda/monki-money/commit/6cb247af6f09267ba76d653ec9459a97d912d665))
* **api:** add the imports and rules endpoints and the import:nab backfill command ([d01505a](https://github.com/MikePineda/monki-money/commit/d01505a667a03c76fe5d51580ca3b7b0c8f4f85e))
* **api:** add the ledger schema, models and pure reporting domain ([3a226be](https://github.com/MikePineda/monki-money/commit/3a226be8ce38ca79e596628bfdf79424d6a85151))
* **api:** add the LLM layer (MiniMax via the Anthropic SDK, fake, quota) ([b684efd](https://github.com/MikePineda/monki-money/commit/b684efdc829f2831da03f282e891ca81c75b9ba9))
* **api:** add the llm_usage table and shared LLM enums ([cc66fb2](https://github.com/MikePineda/monki-money/commit/cc66fb22c81196e2a19d23565c21af037793dc01))
* **api:** add the llm:smoke command and the LLM docs ([faf9259](https://github.com/MikePineda/monki-money/commit/faf925983f67569434cf79c146ee6444a1a8869c))
* **api:** add the NAB CSV parser and the pure import domain ([0761187](https://github.com/MikePineda/monki-money/commit/0761187646f11f85c870f190232b73a671b84223))
* **api:** add the tenancy schema, models and shared taxonomy ([4daa086](https://github.com/MikePineda/monki-money/commit/4daa0864d00281b2b56cab5331c11eafb233889e))
* **api:** add transactions, transfers and reports endpoints ([01d7209](https://github.com/MikePineda/monki-money/commit/01d72094eb15d12cd49d78630ee3d94aaae79ef5))
* **api:** align the LLM suggester with the classify contract ([bd69c25](https://github.com/MikePineda/monki-money/commit/bd69c254fcebf472580c559e4505961a733f8fa7))
* **api:** auth, households, accounts and categories foundation ([6774ffd](https://github.com/MikePineda/monki-money/commit/6774ffd671fb325de1c431a2b94e55fbe3ea78b7))
* **api:** import service, review endpoints, merchant rules and NAB backfill command ([c1615be](https://github.com/MikePineda/monki-money/commit/c1615be8b5f4e8b51b37d1a81589d181c4d19d62))
* **api:** ledger — transactions, transfers, splits, reports, privacy, CSV export ([9cd0c94](https://github.com/MikePineda/monki-money/commit/9cd0c94813cf59aa825a6e2e90657b2465fd53bd))
* **api:** let a member leave the household ([d7523ec](https://github.com/MikePineda/monki-money/commit/d7523ecbfbed1a0cc3c9e5463ba5a1e08d482fdf))
* **api:** let a verified user without a household create one ([7906131](https://github.com/MikePineda/monki-money/commit/7906131cc86f3a4d4ce2f4471d1ffbc1de4e6c63))
* **api:** let POST /transactions record a scanned receipt as its source ([291a888](https://github.com/MikePineda/monki-money/commit/291a8885ec42430cf231188e144fda2c0a45bf59))
* **api:** NAB CSV parser, row hashing, matcher and category suggesters (pure domain) ([78c7e59](https://github.com/MikePineda/monki-money/commit/78c7e59bb3a8724539893c17baa3a04b8f27f8e2))
* **api:** presign direct uploads of receipt photos ([70e9221](https://github.com/MikePineda/monki-money/commit/70e922114c88fe792785a5983975f64be4e8aaf5))
* **api:** project savings goals from the average monthly net ([7bdb0f9](https://github.com/MikePineda/monki-money/commit/7bdb0f967721a12a424f8896c9ee62bf77131a6a))
* **api:** receipt scanner with direct-to-bucket uploads ([a838c97](https://github.com/MikePineda/monki-money/commit/a838c970c8daa81f415ca70f06bae2ef821b9fd5))
* **api:** savings goals with projections and monthly insights ([c3c5b05](https://github.com/MikePineda/monki-money/commit/c3c5b052ee83e99bddb51c989afbcc5a0417f025))
* **api:** scan uploaded receipt photos with the vision model ([2ff4817](https://github.com/MikePineda/monki-money/commit/2ff48179283bc9ade583bd46211b128a3a67f4d0))
* **api:** seed a smoke user in its own household from SMOKE_EMAIL/SMOKE_PASSWORD ([e2b69f1](https://github.com/MikePineda/monki-money/commit/e2b69f1f160b16456ab756b59f53b960ba55ab45))
* **api:** swappable LLM provider layer (Anthropic-compatible, fake, usage, quota) ([bb6ebf9](https://github.com/MikePineda/monki-money/commit/bb6ebf9eb7fa65b594351a4d7159b50d049281e0))
* **api:** turnstile behind env, 6-digit verification code, leave and create household ([7191960](https://github.com/MikePineda/monki-money/commit/7191960ebc6d89d6e51a92b6ddfde774aa91a5b6))
* **api:** verify Cloudflare Turnstile on sign-up, login and forgot password ([6729595](https://github.com/MikePineda/monki-money/commit/6729595f782021fe7c37418a2e8a8f970df71aff))
* **api:** verify the email with a 6-digit code as well as the link ([6771976](https://github.com/MikePineda/monki-money/commit/677197685f3d5af4dbc8fa9cc89adbe1d5a0217a))
* **ops:** Bruno smoke collection, smoke user, /ship and /pulse skills ([033e468](https://github.com/MikePineda/monki-money/commit/033e468779eb10ab82852355a78b8e580f57511f))
* **web:** add auth, onboarding, invitation and settings screens ([3781388](https://github.com/MikePineda/monki-money/commit/3781388aac56f8567d977a9f5920a00b8d1c53dd))
* **web:** add design tokens, self-hosted Inter and the PWA manifest ([18f5b09](https://github.com/MikePineda/monki-money/commit/18f5b09306b6538a7d39ef7abd60cb80da30641e))
* **web:** add i18n, theme store, toasts and PWA update services ([86e774d](https://github.com/MikePineda/monki-money/commit/86e774d3f28ffde38914f4c280e3103b1db7f65f))
* **web:** add markdown-lite, relative time, reorder and goal domain helpers ([5171726](https://github.com/MikePineda/monki-money/commit/51717261a3ccabc07a64ed5274469f81835cd894))
* **web:** add month store, ledger data access and pure quick-add and insight rules ([abb410c](https://github.com/MikePineda/monki-money/commit/abb410c421820f17ea4ec15ccbc068c06929a6e8))
* **web:** add pure chart layout math in domain/charts ([f67c927](https://github.com/MikePineda/monki-money/commit/f67c927fc43b5104fdf45006a7c7e47c0e7bb109))
* **web:** add pure money, month and locale domain helpers ([b437e43](https://github.com/MikePineda/monki-money/commit/b437e43806f424677be9649a1953798b4442c582))
* **web:** add shared chart components with table views ([72afca5](https://github.com/MikePineda/monki-money/commit/72afca53e49ee9591e02560df814eadfe73c1ef4))
* **web:** add the app shell, placeholder tabs and the ui-kit gallery ([6666117](https://github.com/MikePineda/monki-money/commit/6666117aeb4e5fb9125123e5adf171800f9a5bb6))
* **web:** add the charts gallery and apply visual QA fixes ([b363901](https://github.com/MikePineda/monki-money/commit/b3639016b955a14b6cc66890170498d2ce2ce46c))
* **web:** add the goal card, form, stat and delete confirmation parts ([aef9901](https://github.com/MikePineda/monki-money/commit/aef990152c54959a9c237183ac5363d3463a8fd9))
* **web:** add the goals data access, catalogue and list/detail stores ([832bc36](https://github.com/MikePineda/monki-money/commit/832bc363003f4ba07486235f1616a5ec36290cc6))
* **web:** add the insights data access and store with a per-month cache ([2bf471d](https://github.com/MikePineda/monki-money/commit/2bf471dcb968a6bf4186dde0a8c306d0020eee16))
* **web:** add the pure offline outbox domain module ([2332b55](https://github.com/MikePineda/monki-money/commit/2332b55d44a5ba7172036ec94d8b98cae64e8bc4))
* **web:** add the savings goals screens and their entry under More ([1e561c2](https://github.com/MikePineda/monki-money/commit/1e561c2e21e5724818c0aeda3919c2086d6df4ff))
* **web:** add the session store, route guards and a lazy API client ([84e1d21](https://github.com/MikePineda/monki-money/commit/84e1d2116c0c6b39db326aa78f16e520c327b32c))
* **web:** add the ui-kit with CDK harnesses ([dcbe345](https://github.com/MikePineda/monki-money/commit/dcbe3458e12573fde67d5c69a5b7d7650e39a736))
* **web:** add transactions list, edit and split sheets, and categories screen ([7e4dfba](https://github.com/MikePineda/monki-money/commit/7e4dfba1b842de21eae58fd5d1d1f5321d6bce71))
* **web:** auth, onboarding, invitations and settings screens ([feda5ca](https://github.com/MikePineda/monki-money/commit/feda5ca5604d9d5f25f0e2031a29565f1761cf85))
* **web:** bank import upload, review and result screens ([99f7e79](https://github.com/MikePineda/monki-money/commit/99f7e792c314bda68e92acbf7902bca4ac121146))
* **web:** build quick add and the month view ([ece9615](https://github.com/MikePineda/monki-money/commit/ece96156b0154d7a4269f5b5adb43603f558e26c))
* **web:** confirm the email with the 6-digit code on the verify screen ([f5104b2](https://github.com/MikePineda/monki-money/commit/f5104b2e19e580f8b5949ca1a0da127fd2cf7c5a))
* **web:** csv import screens, review pattern and merchant rules ([a176543](https://github.com/MikePineda/monki-money/commit/a176543b0a3ccb971aaa15fa6d3d863f72280d0d))
* **web:** design tokens, ui-kit, i18n, theme and PWA shell ([90a9a87](https://github.com/MikePineda/monki-money/commit/90a9a87382d12a628f26bd11079d9ec881783833))
* **web:** import data access and the upload and review stores ([4b71ff3](https://github.com/MikePineda/monki-money/commit/4b71ff3cbdce3355cb24e5be93bf51421bbbc57e))
* **web:** import review row state machine and upload outcomes ([4f96ffd](https://github.com/MikePineda/monki-money/commit/4f96ffdafe51672a78a6fddf2314fc902cb2bc74))
* **web:** let a member leave the household from settings ([c695589](https://github.com/MikePineda/monki-money/commit/c6955899bb1854cd4e6d709737f754e74447cfd9))
* **web:** let a verified user without a household create one ([35d643b](https://github.com/MikePineda/monki-money/commit/35d643b93fe6590539c66e3d9f0d1901ab61e40f))
* **web:** mark a target month on the projection chart ([44a3cf6](https://github.com/MikePineda/monki-money/commit/44a3cf649aa7657218057159e3bcba54421fca49))
* **web:** merchant rules screen and import entries in settings ([00c9283](https://github.com/MikePineda/monki-money/commit/00c92834be622e7f0455ef28e9835be5767dc55d))
* **web:** offline outbox for quick add with a sync pill ([130f537](https://github.com/MikePineda/monki-money/commit/130f5371e3553d4061d85a4dfa2d2be5105af7a6))
* **web:** open the receipt scanner from quick add and the More menu ([fbc9649](https://github.com/MikePineda/monki-money/commit/fbc964986743497b43aa3d0ff6103b47a69f1dc0))
* **web:** optimise receipt photos on the device before upload ([148ef25](https://github.com/MikePineda/monki-money/commit/148ef25152de71e031afd26383b4170601142071))
* **web:** queue quick add entries in the outbox when offline ([870dc10](https://github.com/MikePineda/monki-money/commit/870dc107b0752e6213a20924c92c235615b09e97))
* **web:** quick add and month view ([f4fe417](https://github.com/MikePineda/monki-money/commit/f4fe417ba9f431f603c45a1a445727a61897e83c))
* **web:** receipt draft defaults and split-by-lines rules ([813e742](https://github.com/MikePineda/monki-money/commit/813e742d6aad2ed7eed23e964c8e9d28bc237122))
* **web:** receipt review store saves the draft as a receipt expense ([f1737ca](https://github.com/MikePineda/monki-money/commit/f1737ca6cc320e07ddb5286f86379529872f906f))
* **web:** receipt scan store with direct upload and scan ([61f0b37](https://github.com/MikePineda/monki-money/commit/61f0b37c23ad122520dafb2ccfc7fae3e8b3b57f))
* **web:** receipt scanner screen at /scan with capture and review ([8e03366](https://github.com/MikePineda/monki-money/commit/8e03366969c0a65eb53860b557e1816c36decbe9))
* **web:** receipt scanner with direct-to-bucket upload ([fa49e23](https://github.com/MikePineda/monki-money/commit/fa49e23fead858fd0bc8040b5e808ac9b3c0fc53))
* **web:** refresh the household directory behind quick add ([7e6c624](https://github.com/MikePineda/monki-money/commit/7e6c624aa3b3bce35e9be8b0439d36dd206e8666))
* **web:** render the Cloudflare Turnstile check on login, sign-up and forgot password ([0535f77](https://github.com/MikePineda/monki-money/commit/0535f7741526ac8b16deea0e0f7866b2fa635278))
* **web:** reusable review list, row triage and bulk bar ([42f3fe4](https://github.com/MikePineda/monki-money/commit/42f3fe4db41d4270c69e30396131ac1d52a324e9))
* **web:** savings goals screens and the monthly insight card ([d41efcb](https://github.com/MikePineda/monki-money/commit/d41efcbd6e3cb90915bcf1864e902e8d22d15b86))
* **web:** show a sync pill and an outbox sheet in the app shell ([631027c](https://github.com/MikePineda/monki-money/commit/631027c5deb9b397eb208b85302608933bfd9591))
* **web:** show the AI-written monthly summary in the Month view ([dc9ad6a](https://github.com/MikePineda/monki-money/commit/dc9ad6a9b096d17709ff86802e11899551766d55))
* **web:** SVG chart kit (bar list, trend line, stacked 100, projection, sparkline) ([c341a40](https://github.com/MikePineda/monki-money/commit/c341a4010857ba19ba690664eb50501577d42739))
* **web:** sync the offline outbox through a root store ([d1bc4f2](https://github.com/MikePineda/monki-money/commit/d1bc4f245918615ca77cdb1e9deb44bf2070461c))
* **web:** the empty month always offers the bank import ([ce8df41](https://github.com/MikePineda/monki-money/commit/ce8df41e76affbd8bdcd63a0f9b5c3c9d73014b8))
* **web:** transactions list, transaction and split sheets, categories management ([3213d0b](https://github.com/MikePineda/monki-money/commit/3213d0bc80940a7f39b32f6ce8667d533fe5f7ef))
* **web:** turnstile widget, verify by code, leave and create household ([e49aeee](https://github.com/MikePineda/monki-money/commit/e49aeee6c80e47b6691d678711786ce21c6e7827))
* **web:** upload service puts a file straight to a presigned URL ([5d0d669](https://github.com/MikePineda/monki-money/commit/5d0d669d8245135eb69637e1d8df7024eca68916))
* **web:** upload service with real progress and error payload extras ([46f6a3f](https://github.com/MikePineda/monki-money/commit/46f6a3fcf104340ffb3e9219f960169d24993694))


### Fixed

* **api:** answer POST /households with the same shapes as GET /auth/me ([3517c65](https://github.com/MikePineda/monki-money/commit/3517c652a5492c20cd00d957238df71d22310303))
* **api:** close the import review findings ([60de142](https://github.com/MikePineda/monki-money/commit/60de142470aa2f12743f03c756a3e72dfe83e30a))
* **api:** lock ledger rows on write and close the review findings ([f2d7b35](https://github.com/MikePineda/monki-money/commit/f2d7b352d2fc020d4306360bec9378e49f23f5a6))
* **api:** read index-signature members with brackets for the web's strict typecheck ([d7af019](https://github.com/MikePineda/monki-money/commit/d7af0197fba00f4e98609508461067d612019417))
* **api:** resolve the hasher lazily and seed the e2e household ([5cd7f59](https://github.com/MikePineda/monki-money/commit/5cd7f5936d89861cc1f1409b5672c5e559c012dd))
* **e2e:** give the E2E API build the fake LLM fixtures ([a1690e4](https://github.com/MikePineda/monki-money/commit/a1690e49fabf060d8aa17870fd2148a28c0da594))
* tear down the e2e stack even after changing directory ([#4](https://github.com/MikePineda/monki-money/issues/4)) ([db07508](https://github.com/MikePineda/monki-money/commit/db07508fcad3c3b644df0678c9e5c9a6cf940f48))
* **web:** a blocked bucket upload while online is not reported as offline ([e1bb678](https://github.com/MikePineda/monki-money/commit/e1bb6787e329254d1016c415fb29e68500b418d2))
* **web:** apply visual QA fixes from the 390px light and dark review ([2116f59](https://github.com/MikePineda/monki-money/commit/2116f59574467779218a5d94269ff9f1723f0943))
* **web:** call joint payers Shared in the import screens like elsewhere ([4541998](https://github.com/MikePineda/monki-money/commit/4541998d2fd15e15138fed463c9dec9fcca4143e))
* **web:** keep a bulk refusal on screen instead of a zero-count toast ([6c66433](https://github.com/MikePineda/monki-money/commit/6c664336dac454b2516cbe9a6e0f40fb6b4543ed))
* **web:** keep quick add usable after a save and re-check the session per tab ([91187d1](https://github.com/MikePineda/monki-money/commit/91187d1c093207afe6394edcb42597d956832d77))
* **web:** keep the PWA service worker from proxying the Turnstile script ([4da3720](https://github.com/MikePineda/monki-money/commit/4da3720d47a3ee75eb0bc5d5b77a63e297476e6d))
* **web:** lay the goal figures out two by two and label the target inside the plot ([acd24d1](https://github.com/MikePineda/monki-money/commit/acd24d17f7d71c1417a1d210793a68f323bfff95))
* **web:** open quick add offline with the accounts already loaded ([4691f49](https://github.com/MikePineda/monki-money/commit/4691f495df098f370cc43d05c4402d9497f43c37))


### Security

* **api:** harden invitations, throttles, tokens and error output ([784284c](https://github.com/MikePineda/monki-money/commit/784284cf56a828bcb36af85e16fab4deda17b10e))
* **api:** reject merchant regex rules that can backtrack catastrophically ([31cef38](https://github.com/MikePineda/monki-money/commit/31cef38fb0f09ecebe4148184847eb86fb8b2851))
* **api:** use scrypt N=2^16 p=2 to halve per-hash memory ([2e788d6](https://github.com/MikePineda/monki-money/commit/2e788d6494ba646ccc519b1a81aa514d4b1091f7))


### Changed

* **api:** look for the smoke user's housemates without $extras ([5340385](https://github.com/MikePineda/monki-money/commit/53403856f36a9efc71508105a7e957fd15445aee))
* **api:** share the model's category choices between features ([d60c6fd](https://github.com/MikePineda/monki-money/commit/d60c6fd4675f86f3dad363d2f4abd6a155c29c33))
* **web:** build create bodies from the shared transaction form drafts ([df3301d](https://github.com/MikePineda/monki-money/commit/df3301dfaac4d79d68aeddfc165aa8a58354e9d8))
* **web:** keep validationRules out of the initial bundle ([c0c7bde](https://github.com/MikePineda/monki-money/commit/c0c7bdeaebef0b3ce4015b652e8d0047df115233))
* **web:** share one transaction and transfer form between quick add and the sheets ([b8500d9](https://github.com/MikePineda/monki-money/commit/b8500d96173d1b205dd57751a60fbdd5bea5958f))
* **web:** the last used account key lives in core/platform ([fd66a69](https://github.com/MikePineda/monki-money/commit/fd66a69de60691d12edc02fe6303f509d35dc454))


### Dependencies

* add production image and local stacks ([83ba3a7](https://github.com/MikePineda/monki-money/commit/83ba3a7e3ccca4533666f76a9f2eb268b3ea81ae))
* **deps:** Bump the tooling group across 1 directory with 2 updates ([#1](https://github.com/MikePineda/monki-money/issues/1)) ([4ab261f](https://github.com/MikePineda/monki-money/commit/4ab261f47287a7daea7276dcb939a26478960a84))
* **docker:** keep sharp's prebuilt binaries in the runtime image ([4fbe872](https://github.com/MikePineda/monki-money/commit/4fbe872efaa83c1e0fed89b14e65713cc1ac8077))

## Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/). This file is generated by
release-please from Conventional Commits: do not edit it by hand. The open
release pull request is the "Unreleased" section.
