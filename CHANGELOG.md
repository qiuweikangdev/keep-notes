## [2.27.2](https://github.com/qiuweikangdev/keep-notes/compare/v2.27.1...v2.27.2) (2026-12-27)


### Bug Fixes

* accept matching floating saves before reopening a linked note ([563dd65](https://github.com/qiuweikangdev/keep-notes/commit/563dd654a083e606be4177714cdce917bf922882))
* coordinate linked editor saves and retain conflict copies ([ff1849b](https://github.com/qiuweikangdev/keep-notes/commit/ff1849b68eb99ea558d6a0c33a70176b414a7d13))
* focus new and restored editor bodies without stealing focus ([925390b](https://github.com/qiuweikangdev/keep-notes/commit/925390b19bbdfc3206b1a8a50a79c66230cf9792))
* guard floating editor input until its initial document is ready ([8627a77](https://github.com/qiuweikangdev/keep-notes/commit/8627a77212defd54efae501f01d04a6887313607))
* guard note saves against external edits and missing files ([c7969c2](https://github.com/qiuweikangdev/keep-notes/commit/c7969c251030622a5b1d6e8db6b1ab640408e4c2))
* keep nested list structure and inherit table column alignment ([5f2e09d](https://github.com/qiuweikangdev/keep-notes/commit/5f2e09dcf10dbe21298e0b20537dc7d9aad53322))
* keep pending file comparisons when the same branch resolves ([6f20bef](https://github.com/qiuweikangdev/keep-notes/commit/6f20befbd29ddb9bde64c5bf40cea56e5c22e1ae))
* preserve competing edits within a number or grapheme ([2ea77d6](https://github.com/qiuweikangdev/keep-notes/commit/2ea77d6763be8fa6a9b2e5a68f3922e8098048ca))
* preserve concurrent floating saves from independent windows ([1679f14](https://github.com/qiuweikangdev/keep-notes/commit/1679f14891ed80fa0c671010940da78778e8fd22))
* preserve conflicting edits at shared document boundaries ([53dbade](https://github.com/qiuweikangdev/keep-notes/commit/53dbade2caa9d84cb714627685e031e955fab959))
* preserve full PNG exports and wait for offscreen frames ([12745bc](https://github.com/qiuweikangdev/keep-notes/commit/12745bce6305ac3542dea3e8e70bfd137b6b0860))
* preserve Markdown source lines and front matter on local edits ([04f1d86](https://github.com/qiuweikangdev/keep-notes/commit/04f1d8649e62f33782a5317f83221d24c065dc4d))
* preserve scrollable table layouts across split editor panes ([42fc3cf](https://github.com/qiuweikangdev/keep-notes/commit/42fc3cfd5724e21a6d0bf47d2611337a36fa4ca4))
* restart body click tracking after focusing a code block ([cb11f94](https://github.com/qiuweikangdev/keep-notes/commit/cb11f94bb4e3da792bbd8edb730aedd8958affe5))
* retain unsaved floating conflicts when the owner window is gone ([98766e1](https://github.com/qiuweikangdev/keep-notes/commit/98766e1c2bc1483eb67a1a70d4ecbd8870c17ddd))
* round-trip table images and escape literal rich text ([610f17f](https://github.com/qiuweikangdev/keep-notes/commit/610f17f503ac84b33b145b83365d9d76e97f41b4))
* serialize saves through symlinks and hard links to one note ([26a9445](https://github.com/qiuweikangdev/keep-notes/commit/26a944561f12e6b2c541ef5e4e6f58ebd4104af0))
* sync code edits arriving after window blur without moving focus ([157d591](https://github.com/qiuweikangdev/keep-notes/commit/157d591c415e9c37026c50f7630dc7d08c935a07))


### Performance Improvements

* avoid redundant document scans when switching editor panes ([8cb604c](https://github.com/qiuweikangdev/keep-notes/commit/8cb604c148a812e887a610ba140153eb798953f4))
* defer offscreen code views and release closed note surfaces ([8793c2e](https://github.com/qiuweikangdev/keep-notes/commit/8793c2e34abc81d3841d78b95f89cd4801dcba71))
* limit style recalculation when focusing large documents ([fd68d6f](https://github.com/qiuweikangdev/keep-notes/commit/fd68d6fc805950ae41607314e1099957fb8a69f7))
* show file differences as soon as the local viewer is ready ([8d24bce](https://github.com/qiuweikangdev/keep-notes/commit/8d24bce29c9ff2d7ea01071517af29196487d8cc))
* split window entry points and load diff and Git views on demand ([65e8772](https://github.com/qiuweikangdev/keep-notes/commit/65e87721ff667ce0939215874405be5bc0abbe00))


## Commit Summary

- Compared with: v2.27.1
- Total commits: 25

## [2.27.1](https://github.com/qiuweikangdev/keep-notes/compare/v2.27.0...v2.27.1) (2026-12-13)


### Bug Fixes

* coordinate update installation with application shutdown ([653a29c](https://github.com/qiuweikangdev/keep-notes/commit/653a29c47e6c275abe0c345a2a87e00e121bae7a))
* prevent installation before update packages are ready ([78afe37](https://github.com/qiuweikangdev/keep-notes/commit/78afe37a744f29342bff91c913db17205aadf0f1))
* reconcile editor dirty state after automatic saves ([cb009d0](https://github.com/qiuweikangdev/keep-notes/commit/cb009d0dd457c6db683ad3aac7c6835364931d5e))
* restore editor input when update verification times out ([5d85065](https://github.com/qiuweikangdev/keep-notes/commit/5d85065414aafa6c2f85cbc8464e93ea6f5b11ee))
* save all editor documents before installing updates ([d05dece](https://github.com/qiuweikangdev/keep-notes/commit/d05dece77777498dda0310aacc5f12cb28eeec6e))


## Commit Summary

- Compared with: v2.27.0
- Total commits: 5

# [2.27.0](https://github.com/qiuweikangdev/keep-notes/compare/v2.26.1...v2.27.0) (2026-12-13)


### Bug Fixes

* activate the panel that creates a new editor tab ([56220a1](https://github.com/qiuweikangdev/keep-notes/commit/56220a1936f59534deb49b0ba47d1577518d5845))
* adapt rich text gutters consistently across narrow editors and previews ([c528b86](https://github.com/qiuweikangdev/keep-notes/commit/c528b8690f8650b10c865356508fa572964d223d))
* adapt source editor padding to narrow panes and floating windows ([91b22b8](https://github.com/qiuweikangdev/keep-notes/commit/91b22b8031fc17d2a43befed9dd137730cd5b5a3))
* bind discard confirmation to the selected Git files and status ([f24e54e](https://github.com/qiuweikangdev/keep-notes/commit/f24e54e82311ad67123d45f621545491a92f5399))
* bind tab renames to the original document across file loads ([9a69241](https://github.com/qiuweikangdev/keep-notes/commit/9a69241d6515a8fc46cc766c58a591a565d84eb7))
* classify Git failures and protect remote details in errors ([1cacfd6](https://github.com/qiuweikangdev/keep-notes/commit/1cacfd63e84285554e801dcae10f7a3fc2b50512))
* clip and reuse search highlights within the editor viewport ([606e7b2](https://github.com/qiuweikangdev/keep-notes/commit/606e7b2ec0b7dc3fb6ab9cfccc16023d678fef66))
* constrain editor tab menus to the window bounds ([790ef8b](https://github.com/qiuweikangdev/keep-notes/commit/790ef8b96dce5c5a499e45697b9496a414d882ba))
* disable actions that need file contents while a tab loads ([717c770](https://github.com/qiuweikangdev/keep-notes/commit/717c77050fb53ed67272980ff67be86939cf1516))
* discard working tree files in batches and report partial failures ([6e568a2](https://github.com/qiuweikangdev/keep-notes/commit/6e568a2828622a82775e7665b61ad7f5c15c4ed8))
* dismiss discard confirmation when its Git comparison changes ([545e0e5](https://github.com/qiuweikangdev/keep-notes/commit/545e0e51cb07c47b16dd1b2ecd3b8658fc6793d9))
* dismiss the code language picker with Escape outside composition ([d2e1d7e](https://github.com/qiuweikangdev/keep-notes/commit/d2e1d7ecf874a3c6319601a6b94bfc972441d570))
* distinguish empty editor content from missing Git versions ([be5b41e](https://github.com/qiuweikangdev/keep-notes/commit/be5b41e0e6d6d742ad323d0477f73dd9f19dc44e))
* distinguish Git file permissions from remote authentication ([53b2850](https://github.com/qiuweikangdev/keep-notes/commit/53b28509eb9d29532a105b0a0c882e6d7be0eb26))
* distinguish invalid search patterns from empty results ([67cd994](https://github.com/qiuweikangdev/keep-notes/commit/67cd994f6d7bc73b796731167f281a34f3601644))
* drain in-flight writes before closing editor windows ([8288a04](https://github.com/qiuweikangdev/keep-notes/commit/8288a0403ef0c8d23451950b12b49d0e61422c4b))
* fit code language menus inside narrow editor panes ([31735ef](https://github.com/qiuweikangdev/keep-notes/commit/31735ef96d32a03f37de964b4eeb3704a67ad6b7))
* flush pending editor writes before Git working tree operations ([f9bbb48](https://github.com/qiuweikangdev/keep-notes/commit/f9bbb48d97841e03e878da1cd12a947d9eeaf7d1))
* guard Git index operations against nested workspaces and path patterns ([e64f972](https://github.com/qiuweikangdev/keep-notes/commit/e64f9725376ae3ba52ed47aac519b1571f806c13))
* ignore expired reads when reopening the same file ([0147d91](https://github.com/qiuweikangdev/keep-notes/commit/0147d91eb5254237e637f90c3251859f5a1c5e1a))
* ignore outdated Git comparisons after selection or dialog changes ([35a7d40](https://github.com/qiuweikangdev/keep-notes/commit/35a7d405d92622adc046c3398ac7a64adc1a5672))
* ignore outdated repository checks in the title bar ([a23cd89](https://github.com/qiuweikangdev/keep-notes/commit/a23cd8925ba9d3d5131748dc3a669623ca7f885e))
* invalidate cached blocks after Markdown parser changes ([a958b6b](https://github.com/qiuweikangdev/keep-notes/commit/a958b6b7fadc03f9c6427718d800a686eaf54330))
* isolate Git dialogs from workspace shortcuts and menu actions ([52ed041](https://github.com/qiuweikangdev/keep-notes/commit/52ed041d230aa1101f2d130873e94cd7517098cf))
* keep active editor tabs visible in narrow panels ([223e179](https://github.com/qiuweikangdev/keep-notes/commit/223e17933493b45ad5f458d3a2cc44525a1214c0))
* keep asynchronous saves bound to the original editor document ([7e20e55](https://github.com/qiuweikangdev/keep-notes/commit/7e20e553af3ddefe4af51ecf347d79b571d8f9c9))
* keep close protection until rich edits are serialized ([7155509](https://github.com/qiuweikangdev/keep-notes/commit/71555098a6870fde30243b1785ad61fe81ac1873))
* keep code selections and cursors visible until blur ([8cc8bf6](https://github.com/qiuweikangdev/keep-notes/commit/8cc8bf61a5abcf3128aa26b9d952176cb88390dd))
* keep commit and push under one repository write lock ([8ade82d](https://github.com/qiuweikangdev/keep-notes/commit/8ade82d635d20e6dae57efe750c0c42c6d3a346b))
* keep editor shortcuts out of the code language picker ([ddccb3a](https://github.com/qiuweikangdev/keep-notes/commit/ddccb3a0651f509715fd88ae699367e071078ae4))
* keep editor toolbar actions accessible in short windows ([d88742b](https://github.com/qiuweikangdev/keep-notes/commit/d88742b799cc8126f9b56df0a72d355577682f46))
* keep error details and retry controls reachable in small panes ([20592e8](https://github.com/qiuweikangdev/keep-notes/commit/20592e8331e3e586994915fc29444ce02767cf13))
* keep find controls usable in narrow and short editor panes ([7de46f3](https://github.com/qiuweikangdev/keep-notes/commit/7de46f375e101abb3a78d7888ff6750c740435b4))
* keep floating search focused across deferred editor activation ([e923261](https://github.com/qiuweikangdev/keep-notes/commit/e9232617b00a21dba1a20d979a087fb8adaf5c4f))
* keep focus and Escape scoped to the active Git dialog ([00c39f2](https://github.com/qiuweikangdev/keep-notes/commit/00c39f243fa3103863a7321cd37e506a63a53c30))
* keep image and break examples inside inline code ([281aab4](https://github.com/qiuweikangdev/keep-notes/commit/281aab4356fe9794b58a1ba4fe33ab00bc066737))
* keep linked quotes active when pressing backspace ([9b8b3b5](https://github.com/qiuweikangdev/keep-notes/commit/9b8b3b580dfc5293ebdcb90f3bfb1a24010db88e))
* keep quick editor content reachable beneath long error messages ([7880142](https://github.com/qiuweikangdev/keep-notes/commit/788014250bb3735447f5f344b2e633517421087b))
* keep source tabs open when switching fails to save ([edee414](https://github.com/qiuweikangdev/keep-notes/commit/edee414b56f83aa404788fb5077d70005ed4f434))
* keep staged Git snapshots separate from live editor changes ([d94ab3d](https://github.com/qiuweikangdev/keep-notes/commit/d94ab3d389b14f970068c0cc19a429765d310815))
* keep the latest Git feedback visible and readable ([788007f](https://github.com/qiuweikangdev/keep-notes/commit/788007f2f9f589df5ef60bd1c6ba20ade8db0e61))
* keep the source caret stable while search is open ([f154fb6](https://github.com/qiuweikangdev/keep-notes/commit/f154fb614422bbe3388bdd60033de27a04e591c0))
* label Git comparison sources and open staged changes read-only ([3c47362](https://github.com/qiuweikangdev/keep-notes/commit/3c47362e6c06af6e0fd210c9efa6ca5017e1ffa6))
* leave inactive preview scrollbars in control of their pane ([f389f1f](https://github.com/qiuweikangdev/keep-notes/commit/f389f1fa83f0872fadb72b71e931e1ade0d260d7))
* leave source shortcuts to the IME during composition ([751fb9c](https://github.com/qiuweikangdev/keep-notes/commit/751fb9c87ca26dd97595e9a01a2b7c9ec1b50881))
* let keyboard users leave source editing with Escape and Tab ([b970de5](https://github.com/qiuweikangdev/keep-notes/commit/b970de520c56a677d579c21f7621d44072cc6235))
* let users retry a failed rich text switch in the quick editor ([c23474d](https://github.com/qiuweikangdev/keep-notes/commit/c23474d30b1e1acf66cf145cfcdb10ad0eac2d22))
* map empty and CRLF line starts in source shortcut helpers ([3782c62](https://github.com/qiuweikangdev/keep-notes/commit/3782c623cef7404852c3f2a6e45a54159bccf1e1))
* merge split source edits with pending rich text ([af5e7ca](https://github.com/qiuweikangdev/keep-notes/commit/af5e7ca7b9be89aecc5e41256c2ef7f95d506739))
* notify the Git panel after editor saves and workspace file changes ([26461c7](https://github.com/qiuweikangdev/keep-notes/commit/26461c7fc85a21b5480d741103adbb2dc5206cda))
* parse and retain indented Markdown code blocks ([c68f71c](https://github.com/qiuweikangdev/keep-notes/commit/c68f71c483745d73da3fdba6386321ba0b9136c8))
* persist rich formatting in individual table cells ([b2a3ae3](https://github.com/qiuweikangdev/keep-notes/commit/b2a3ae313a736ba21c56aa6404d9c57ae4ec066a))
* preserve blank lines between standalone CR and LF on outdent ([1e809f9](https://github.com/qiuweikangdev/keep-notes/commit/1e809f97282cb3fe88961d0da213c5b9e7251fb2))
* preserve final blank lines in fenced code ([26b13fc](https://github.com/qiuweikangdev/keep-notes/commit/26b13fc18812eed4045fbb7cb56520095a61b314))
* preserve floating source focus while navigating search ([b35416c](https://github.com/qiuweikangdev/keep-notes/commit/b35416c2c0da335823f199960448b34582707274))
* preserve gaps above visible blocks when restoring pane scroll ([bab3c90](https://github.com/qiuweikangdev/keep-notes/commit/bab3c90ba9252ac91bd0391347f0ff07ac7c6a19))
* preserve incoming quick editor markdown when rich loading fails ([d5f5999](https://github.com/qiuweikangdev/keep-notes/commit/d5f5999ac70f53f629bcb9d00dc33269911c0a73))
* preserve keyboard actions inside Git change rows ([917e605](https://github.com/qiuweikangdev/keep-notes/commit/917e605f9cf45b14bfeda07cd58839b59d64fd43))
* preserve list-like lines in quoted code blocks ([3e86916](https://github.com/qiuweikangdev/keep-notes/commit/3e86916cf139eb287140e879d4fd788f13d568ea))
* preserve Markdown structure around inline angle brackets ([ea1276f](https://github.com/qiuweikangdev/keep-notes/commit/ea1276f4ab3846fdb8ba30cd8228495b90e59926))
* preserve native undo for Markdown source shortcuts ([4f10009](https://github.com/qiuweikangdev/keep-notes/commit/4f10009628162a6dae3c9df152e3faefb2316dfc))
* preserve native undo while editing find and replace fields ([cfb93a4](https://github.com/qiuweikangdev/keep-notes/commit/cfb93a4e75bbc9e3cdf68d0319fef26d736b9b0f))
* preserve sibling branches and statements when folding code ([fb46fea](https://github.com/qiuweikangdev/keep-notes/commit/fb46fead0411356a58e284cc5148cb74feb1ce87))
* preserve source line endings and textarea shortcut offsets ([65edad3](https://github.com/qiuweikangdev/keep-notes/commit/65edad3ffa364ebf10c29c944725280b72228980))
* preserve source selections when a split pane synchronizes text ([2526e58](https://github.com/qiuweikangdev/keep-notes/commit/2526e584139168317e90a0aca395cc2e0c5b281b))
* preserve unrelated code folds across undo and redo ([b6e95d4](https://github.com/qiuweikangdev/keep-notes/commit/b6e95d4659f7dea1d53d6d72e48a444c6e8b1a2b))
* prevent edits to the previous document during file transitions ([ef3545a](https://github.com/qiuweikangdev/keep-notes/commit/ef3545a2f96d88251b1b49cc0d1dd2f1c848f31b))
* prevent Git file actions from targeting namesakes in nested workspaces ([49c9f73](https://github.com/qiuweikangdev/keep-notes/commit/49c9f73aa311a4e452a829fc1ff98216326fe13e))
* prevent overlapping Git writes across windows in the same repository ([3f0451f](https://github.com/qiuweikangdev/keep-notes/commit/3f0451f45d3344d64df94f5fc7e503e736143537))
* prevent repeated branch submissions from Enter in Git inputs ([d5bf482](https://github.com/qiuweikangdev/keep-notes/commit/d5bf4823b1c6a4d7181eeea4a27cc3443a855ee9))
* prevent selecting unrelated text between search matches ([2b1bf44](https://github.com/qiuweikangdev/keep-notes/commit/2b1bf4404544fe2bf5dc5f1d2f5b29f9a6b3425b))
* prevent splitting editor tabs while their files are loading ([681bdee](https://github.com/qiuweikangdev/keep-notes/commit/681bdee70b1cfa8ffbfe755d104facd75afc2295))
* protect cached edits from delayed file reads ([2a68bac](https://github.com/qiuweikangdev/keep-notes/commit/2a68bacfab4675da3d1f0a0749977bf65982f581))
* protect pending saves and synchronize split tabs during Git discard ([1d38b6f](https://github.com/qiuweikangdev/keep-notes/commit/1d38b6fc82afdca6aa52c18f659e0e0f1e473465))
* recognize Unicode word boundaries in editor search ([1c7007b](https://github.com/qiuweikangdev/keep-notes/commit/1c7007b8ab3139226342335fb73f214d4f7124f7))
* refresh Git changes without reopening a previous workspace ([593ea3c](https://github.com/qiuweikangdev/keep-notes/commit/593ea3c25b882c093bf1f9d4161b0365f1b2860b))
* refresh staged files when a local Git commit is rejected ([bbbf747](https://github.com/qiuweikangdev/keep-notes/commit/bbbf74771a4c9ea2432f6a5ccd39ba8a740c0c5c))
* release expired editor write snapshots across paths ([efd39c0](https://github.com/qiuweikangdev/keep-notes/commit/efd39c0de591862b69f6e1d5bc95d837b54a0db9))
* replace only visible rich text using document positions ([ee4e172](https://github.com/qiuweikangdev/keep-notes/commit/ee4e1724da9df073273a02bc56240971e4ab5d70))
* report failed file switches without moving background selection ([f429852](https://github.com/qiuweikangdev/keep-notes/commit/f4298528d87146b8aafa90e5a1661aba905636f6))
* report Git upload errors at the failing stage ([885864c](https://github.com/qiuweikangdev/keep-notes/commit/885864c298cdb937a83f336a8d859c5566e90f7b))
* report staging failures and prevent repeated staging writes ([bb98ac8](https://github.com/qiuweikangdev/keep-notes/commit/bb98ac8b10a8062e4d22a0662a9285c6315990e0))
* report unreadable Git history versions instead of empty text ([55e3324](https://github.com/qiuweikangdev/keep-notes/commit/55e3324840c1544fb7a395ded32ea36ecbca120f))
* restore floating find focus after switching modes or expanding ([31b2242](https://github.com/qiuweikangdev/keep-notes/commit/31b2242ecc8604ebb223d9ec82653f00bef90648))
* restore keyboard focus after closing editor tabs ([df2a03b](https://github.com/qiuweikangdev/keep-notes/commit/df2a03b39c48add6eacac3576daa36b14f522324))
* restore replacement undo when reopening the search panel ([7b5e34e](https://github.com/qiuweikangdev/keep-notes/commit/7b5e34e0f29659c3441a9ae181f242a9750090fe))
* restore source highlights on repeated find requests ([9185e96](https://github.com/qiuweikangdev/keep-notes/commit/9185e96597d9ff985fe268b61aa675d475dc46ff))
* restore source shortcut selections before the next input ([8abe981](https://github.com/qiuweikangdev/keep-notes/commit/8abe981bebd22d12e7ef0a3afab8e47cfa7a2519))
* restore source tab scroll without rerendering on every scroll ([fbb45a2](https://github.com/qiuweikangdev/keep-notes/commit/fbb45a2c606ef845b2cf7059919a3ca2da3fd7e2))
* restore tab focus in the active pane after closing a split ([1785cf4](https://github.com/qiuweikangdev/keep-notes/commit/1785cf4561352b5217d3dc4484cfd0838831a2a8))
* restore unsaved editor drafts from clean files without a Git checkout ([aa4b238](https://github.com/qiuweikangdev/keep-notes/commit/aa4b238ba42bee6cb1227771820c890841cc2e9c))
* restrict destructive diff actions to working tree changes ([64977ae](https://github.com/qiuweikangdev/keep-notes/commit/64977ae491b301bd8d32c083c082bf7a6febc551))
* restrict Git discard to exact changed files under the repository root ([cce22ea](https://github.com/qiuweikangdev/keep-notes/commit/cce22ea4732f81b781bce6b7bbcc6f4a38e076e9))
* retain escaped Markdown on unchanged lines ([4c7e9a5](https://github.com/qiuweikangdev/keep-notes/commit/4c7e9a53276158b83458374126170aa2b858b8ec))
* retain inline images across large Markdown edits ([dda68df](https://github.com/qiuweikangdev/keep-notes/commit/dda68dfb660229a05396641f49bd6dcafd361801))
* retain source line numbers in folded code previews ([d39d1ba](https://github.com/qiuweikangdev/keep-notes/commit/d39d1ba2c54999a54ea82b5c383b560d028a48d4))
* retain the initial quick editor draft across strict mode effect replay ([8c977fb](https://github.com/qiuweikangdev/keep-notes/commit/8c977fb6fc868b8f63aa6d2f2237350c71095f09))
* retry the failed path on first file load ([6b8da84](https://github.com/qiuweikangdev/keep-notes/commit/6b8da84d06a9a1d11022fa91838b14be5d693454))
* return focus from search controls and respect IME composition ([0f1fbec](https://github.com/qiuweikangdev/keep-notes/commit/0f1fbec486a73ed918b2dff9c4d33ba1e92acdd8))
* reveal code matches inside nested folds without stealing focus ([b30fa31](https://github.com/qiuweikangdev/keep-notes/commit/b30fa31eb3118efdb8267be90dbb4478737926ec))
* reveal search hits in folded and virtualized code blocks ([bf2eb8f](https://github.com/qiuweikangdev/keep-notes/commit/bf2eb8f3c78cdc60e2e7ab6981de07427a25c3c9))
* round-trip image captions and preview widths ([27c3e29](https://github.com/qiuweikangdev/keep-notes/commit/27c3e29f0443e05b5304799252b52a61a44bffcc))
* route editor shortcuts to the focused split pane ([abf2fac](https://github.com/qiuweikangdev/keep-notes/commit/abf2fac02b6ded9ca129cfeeef78a37e33c78368))
* save explicit changes to standalone Markdown images ([56f0807](https://github.com/qiuweikangdev/keep-notes/commit/56f080710d5b5aa9213755f4d31d4fe78a87ee84))
* scan Markdown line endings without CRLF backtracking ([6f4605f](https://github.com/qiuweikangdev/keep-notes/commit/6f4605fcd994baac92f074f540766f4be1bb7b14))
* scope Git history and detail requests to the current selection ([42666f0](https://github.com/qiuweikangdev/keep-notes/commit/42666f0bc631a13b7f5e0d9aab84d9f2b808ca2b))
* scope Git panel requests and pending writes to their workspace ([35fdede](https://github.com/qiuweikangdev/keep-notes/commit/35fdede9f3403b454f422c96875bf31e636e2095))
* scroll to and highlight source search results without taking focus ([9fbe298](https://github.com/qiuweikangdev/keep-notes/commit/9fbe298ef8512193ef5b6bdc08cd8c853e9d172a))
* show code copy focus and report failed clipboard writes ([fa40f42](https://github.com/qiuweikangdev/keep-notes/commit/fa40f42dfaddd870a8c162b4d8dc4fa30d1ff512))
* skip discard confirmation for unchanged editor files ([2d79d6f](https://github.com/qiuweikangdev/keep-notes/commit/2d79d6f9ee0b5eb5a89c06a01837d37bb12d4a59))
* split the editor tab selected by the context menu ([b9c0f90](https://github.com/qiuweikangdev/keep-notes/commit/b9c0f901a652bad9e806d01f0b91d4b8445e1176))
* stop closing a reused tab when its document changes ([8b67d6b](https://github.com/qiuweikangdev/keep-notes/commit/8b67d6bc885784348367a697909b527e7f328a49))
* supersede stale main window saves on floating edits ([fbd0a43](https://github.com/qiuweikangdev/keep-notes/commit/fbd0a43d7ef43aed195790b7bcd674c1b245effc))
* support keyboard navigation and native selection in code language pickers ([72e1e26](https://github.com/qiuweikangdev/keep-notes/commit/72e1e267074081095971ac814f63f90e134533ed))
* unfold the visible code scope before nested folds ([34062a2](https://github.com/qiuweikangdev/keep-notes/commit/34062a2b4efb45bbcba0d0a74dc635bdc9f70988))
* use visible document matches for floating editor replacements ([1f2c3f6](https://github.com/qiuweikangdev/keep-notes/commit/1f2c3f6c1254ceb03607a2f718467e9251282c13))
* wait for pending split edits before source replacement ([9f8c575](https://github.com/qiuweikangdev/keep-notes/commit/9f8c575a0ccfd4e30776ab5204d6f83e23ea1088))
* wait for split source edits before running editor tab actions ([8f147b4](https://github.com/qiuweikangdev/keep-notes/commit/8f147b44862a0be1bae03644afd6892b7d056a13))


### Features

* add Git actions to the active tab menu ([2b3ee41](https://github.com/qiuweikangdev/keep-notes/commit/2b3ee41e39fb481ba9dd7ae6c304906e422941fb))
* log environment presence flags for slow or failed Git pushes ([a213189](https://github.com/qiuweikangdev/keep-notes/commit/a2131891c827b6db516b477477eca04193c5327a))


### Performance Improvements

* avoid rebuilding the Git file list while typing a commit message ([59e8b85](https://github.com/qiuweikangdev/keep-notes/commit/59e8b853bb18d2f73f134cfc9435e176b1a13f84))
* coalesce Git status updates and recover failed refreshes ([2846de1](https://github.com/qiuweikangdev/keep-notes/commit/2846de15fa3bb5bed1d5f89c3fb9391318eaeb73))
* compile each search once before scanning rich text blocks ([9e5b1ac](https://github.com/qiuweikangdev/keep-notes/commit/9e5b1acf3b9011638cea17ac789cc262c8ab5446))
* compute code indentation folds in a single pass ([92d88d5](https://github.com/qiuweikangdev/keep-notes/commit/92d88d583f921b97f42d4f72e2c234ba54b28d57))
* forward editor snapshots only to linked floating windows ([0f9f001](https://github.com/qiuweikangdev/keep-notes/commit/0f9f001b797664cd876d048a16674af8ba37ff84))
* index Git changes and reuse staged file trees ([36a8ac1](https://github.com/qiuweikangdev/keep-notes/commit/36a8ac18478b3b4af4cfe5016665e8ffb6afe6be))
* release the Git panel before post-push status scans finish ([c43e8eb](https://github.com/qiuweikangdev/keep-notes/commit/c43e8eb3f3921b075d1af8481a7b7c21592c5758))
* share concurrent Git detection requests by workspace ([e048725](https://github.com/qiuweikangdev/keep-notes/commit/e0487255e2bff54ff5636eb8ee1f5da9ea2dbe50))
* share the direct Git push path and track transfer milestones ([593f199](https://github.com/qiuweikangdev/keep-notes/commit/593f19976384a101560613599a43e8b4a7147173))
* skip offscreen paragraph measurements during search scrolling ([08c1aba](https://github.com/qiuweikangdev/keep-notes/commit/08c1aba8ebf50820fbbe9930ab0319ea954b388b))


## Commit Summary

- Compared with: v2.26.1
- Total commits: 139

## [2.26.1](https://github.com/qiuweikangdev/keep-notes/compare/v2.26.0...v2.26.1) (2026-11-10)


### Bug Fixes

* normalize pasted rich text and trailing markdown breaks ([04c4971](https://github.com/qiuweikangdev/keep-notes/commit/04c4971da8c2b56b0c68d45b8f07eaf30bb4323c))


## Commit Summary

- Compared with: v2.26.0
- Total commits: 1

# [2.26.0](https://github.com/qiuweikangdev/keep-notes/compare/v2.25.6...v2.26.0) (2026-10-12)


### Bug Fixes

* show diff discard tooltip only on hover ([c8cf90f](https://github.com/qiuweikangdev/keep-notes/commit/c8cf90fb2d63ac4a121e80edaaaa8def0821c36e))
* show draft outlines without an open folder ([a32dcaf](https://github.com/qiuweikangdev/keep-notes/commit/a32dcaf377a4c0fbbf122d0d6f398bcde412edf8))


### Features

* add attachment image previews and image diffs ([80b24e8](https://github.com/qiuweikangdev/keep-notes/commit/80b24e806d473d19ccda6b349f1cfaa455addaa3))
* background optimization ([8e67364](https://github.com/qiuweikangdev/keep-notes/commit/8e6736467357b29b5468875ca60fb734680fc5ce))


## Commit Summary

- Compared with: v2.25.6
- Total commits: 4

## [2.25.6](https://github.com/qiuweikangdev/keep-notes/compare/v2.25.5...v2.25.6) (2026-10-11)


### Bug Fixes

* enable find and replace in floating Markdown source ([577561a](https://github.com/qiuweikangdev/keep-notes/commit/577561ad7ec07f5249db6a497de71163d41d579f))
* hide git operation status text ([676dfac](https://github.com/qiuweikangdev/keep-notes/commit/676dfac0b5d1b4cf6c6473d5a83ac12b7a3addbc))
* keep the active tab during floating editor sync ([5ad3ab5](https://github.com/qiuweikangdev/keep-notes/commit/5ad3ab500cb4de3f908f7faafd5c0a2816c8856d))
* paste fenced code blocks into rich editor ([5653cef](https://github.com/qiuweikangdev/keep-notes/commit/5653cef0669bd1680c8c746cea388d622fef13a6))
* persist rich text styles in Markdown HTML blocks ([9b1d836](https://github.com/qiuweikangdev/keep-notes/commit/9b1d836b5b080cf2231f75e74e4a784628fa417c))
* persist table widths and individual cell alignment ([f734c94](https://github.com/qiuweikangdev/keep-notes/commit/f734c9465f7cf57e7352de9470d3578fe407db03))
* preserve inline Markdown images and link titles ([50bdedc](https://github.com/qiuweikangdev/keep-notes/commit/50bdedcad80cd981dd078f2acd3f34cfce72d495))
* preserve paragraph hard breaks in Markdown ([52408c2](https://github.com/qiuweikangdev/keep-notes/commit/52408c284d14991eaeb0ff58686bd7e271d44cd0))
* preserve structured Markdown quotes ([66a033d](https://github.com/qiuweikangdev/keep-notes/commit/66a033d27f5a36990ccd0500d5be40af10669e52))
* reject stale floating editor source updates ([a10f987](https://github.com/qiuweikangdev/keep-notes/commit/a10f987fee449f87672c430c58934db91b32aeb8))
* save newer edits before closing untitled tabs ([8cf75b3](https://github.com/qiuweikangdev/keep-notes/commit/8cf75b338a4d8fec64309f1db2e627d4ffaab81d))
* share untitled documents across split panes ([dd1ccfa](https://github.com/qiuweikangdev/keep-notes/commit/dd1ccfadd56f3b0bb809b7747328a857688c382a))


## Commit Summary

- Compared with: v2.25.5
- Total commits: 12

## [2.25.5](https://github.com/qiuweikangdev/keep-notes/compare/v2.25.4...v2.25.5) (2026-10-06)


### Bug Fixes

* bound rich editor diffing and stabilize composition and saves ([b43fc75](https://github.com/qiuweikangdev/keep-notes/commit/b43fc75d3e45a9cdebca01884cc1f62a8e3bba89))
* prevent table cell whitespace growth ([41298b4](https://github.com/qiuweikangdev/keep-notes/commit/41298b40c274b28cfb928b4ed60cf1f9817a4db7))


## Commit Summary

- Compared with: v2.25.4
- Total commits: 2

## [2.25.4](https://github.com/qiuweikangdev/keep-notes/compare/v2.25.3...v2.25.4) (2026-10-01)


### Bug Fixes

* improve inline code editing and performance ([6fbd9f7](https://github.com/qiuweikangdev/keep-notes/commit/6fbd9f7aaabb4c25f55a7ad942fa4769831fb4f7))
* improve rich text cursor navigation ([8fa4f9c](https://github.com/qiuweikangdev/keep-notes/commit/8fa4f9cf0bf7026ab781a52dec0bda0b7a6292bd))
* preserve dash input in existing list items ([db8b865](https://github.com/qiuweikangdev/keep-notes/commit/db8b8659bbdc77b20919167fa02275c4dd2edb0a))
* preserve git environment and streamline push flow ([5c0fc5a](https://github.com/qiuweikangdev/keep-notes/commit/5c0fc5a5f8093a63111e7113aee959f1841ab384))
* refine diff discard action ([7ac4ac7](https://github.com/qiuweikangdev/keep-notes/commit/7ac4ac7bba7cd05ec6473a812b1e41af15b48c85))
* unify editor undo history ([b40d87f](https://github.com/qiuweikangdev/keep-notes/commit/b40d87f418dc6e58d9c3fbb03d69a465eb41e9a6))


## Commit Summary

- Compared with: v2.25.3
- Total commits: 6

## [2.25.3](https://github.com/qiuweikangdev/keep-notes/compare/v2.25.2...v2.25.3) (2026-09-26)


### Bug Fixes

* constrain root create input width ([47a3f45](https://github.com/qiuweikangdev/keep-notes/commit/47a3f451cf17ce315ba68b2f88d5ab6dd2b9e125))
* omit transient terminal list marker from source ([78fc06d](https://github.com/qiuweikangdev/keep-notes/commit/78fc06d9bd9ec1473f77231beff8a0bb5c8a4340))
* place root create input below root ([4eff54e](https://github.com/qiuweikangdev/keep-notes/commit/4eff54ecf4e6cd052a7d0e7ba2f1abc881e94ca7))
* preserve markdown source until edited ([030ef52](https://github.com/qiuweikangdev/keep-notes/commit/030ef529318cdca8326503addf223a03d929cb39))
* preserve multi-backtick inline code while typing ([64f49ee](https://github.com/qiuweikangdev/keep-notes/commit/64f49ee2657fc084ec62ab4de6cd841ac1c44443))


### Performance Improvements

* yield between large markdown parse batches ([d09f358](https://github.com/qiuweikangdev/keep-notes/commit/d09f358e56a57f8fc39e1cb555824004407a4980))


## Commit Summary

- Compared with: v2.25.2
- Total commits: 6

## [2.25.2](https://github.com/qiuweikangdev/keep-notes/compare/v2.25.1...v2.25.2) (2026-09-22)


### Bug Fixes

* add spacing before expanded minimal tabs ([0538bc4](https://github.com/qiuweikangdev/keep-notes/commit/0538bc4e7e9ad30929b5e557f5ce8570d0732230))
* adjust slash menu shortcuts ([b70aa6e](https://github.com/qiuweikangdev/keep-notes/commit/b70aa6e0d5e1e23a6cc7ea2bd9865e84ea46babd))
* enable scrolling during block drag ([36cfad9](https://github.com/qiuweikangdev/keep-notes/commit/36cfad91d9a353c74228ced0956883a6c7a603c1))
* prevent excessive markdown trailing blank lines ([b4dfada](https://github.com/qiuweikangdev/keep-notes/commit/b4dfada10cd3806fd53a615948c38c2c8088328a))
* refine dark minimal tab selection background ([e108465](https://github.com/qiuweikangdev/keep-notes/commit/e1084658d8d843a9b2f5d1e2fc34db854db8bbf6))
* refine git branch menu styling ([7bb8768](https://github.com/qiuweikangdev/keep-notes/commit/7bb87689b3cc3e8e6623d2d32957a6cee4876c77))
* refine git view toggle controls ([31a5b33](https://github.com/qiuweikangdev/keep-notes/commit/31a5b33e977d4e041f6d916a0179060822b9eef3))


### Performance Improvements

* smooth editor and workspace switching ([db32129](https://github.com/qiuweikangdev/keep-notes/commit/db3212991dc99d70bc293911d26e815b3a1d885a))


## Commit Summary

- Compared with: v2.25.1
- Total commits: 8

## [2.25.1](https://github.com/qiuweikangdev/keep-notes/compare/v2.25.0...v2.25.1) (2026-09-19)


### Bug Fixes

* align minimal mac title bar controls ([af3a1d1](https://github.com/qiuweikangdev/keep-notes/commit/af3a1d1f0221aa78336e1f5884df010024e0ee8e))
* improve search dialog keyboard flow ([cba91a2](https://github.com/qiuweikangdev/keep-notes/commit/cba91a2f9ac0ab807da0b74825a75023cb0d4b12))
* keep outline content clear of bottom actions ([9ba5776](https://github.com/qiuweikangdev/keep-notes/commit/9ba577682b29f9a05f33d6e41f9fa8e6bd6e093e))
* keep rich preview layout in sync ([ad2ea87](https://github.com/qiuweikangdev/keep-notes/commit/ad2ea87ec86ba374abf24a228908319849d4758b))
* prevent minimal tab width flicker ([7ca096c](https://github.com/qiuweikangdev/keep-notes/commit/7ca096c95ee2d7d5423639ef090951ddcdbe230d))
* refine minimal tab selection ([304eb1e](https://github.com/qiuweikangdev/keep-notes/commit/304eb1e9e0ad1f91d53f79d37b770ee11341c654))
* refresh code block layout after pane resize ([b659bca](https://github.com/qiuweikangdev/keep-notes/commit/b659bcad170e24d0b624e2a186a561a39bd23687))
* settle rich surface after tab activation ([88bbeaa](https://github.com/qiuweikangdev/keep-notes/commit/88bbeaa5e2288a130c53aa3356a75b66d920bb14))
* sync code preview when splitting panes ([7bb8806](https://github.com/qiuweikangdev/keep-notes/commit/7bb8806d045b910d5c646f67ca7a3fce44b6e1a1))
* tighten classic outline spacing ([3c6f689](https://github.com/qiuweikangdev/keep-notes/commit/3c6f6896203f88c06ca6bd841e4801fb01f4f95d))


## Commit Summary

- Compared with: v2.25.0
- Total commits: 14

# [2.25.0](https://github.com/qiuweikangdev/keep-notes/compare/v2.24.0...v2.25.0) (2026-09-16)


### Bug Fixes

* add frosted glass to settings sidebar ([9e56329](https://github.com/qiuweikangdev/keep-notes/commit/9e56329940894da501cd527f26aa2815c578cde7))
* add spacing to collapsed compact navigation ([3552cb1](https://github.com/qiuweikangdev/keep-notes/commit/3552cb199d3e85d6542e7a022aeabac0962204b2))
* align collapsed sidebar tab divider ([ce56b74](https://github.com/qiuweikangdev/keep-notes/commit/ce56b74b776af10215f6275c9c4a9fb994bdf4f1))
* align empty state text sizes ([bbb4e25](https://github.com/qiuweikangdev/keep-notes/commit/bbb4e25c31c9a0d255e650765069ef33b284b52e))
* align minimal sidebar action bar ([0cde357](https://github.com/qiuweikangdev/keep-notes/commit/0cde357f94b2b83d06912f50b780e7ca827fee5f))
* align settings sidebar material ([38c15aa](https://github.com/qiuweikangdev/keep-notes/commit/38c15aaf61c121be1f0030f0f91800f878edaff6))
* align sidebar bottom action bar background ([929c1dc](https://github.com/qiuweikangdev/keep-notes/commit/929c1dc7eb4d7b1999ff359e940dd74529d82c56))
* align sidebar material and action menu ([07657bc](https://github.com/qiuweikangdev/keep-notes/commit/07657bc0f8fc01f49e8b8449c3d7242bcd18b1ec))
* align split pane headers in minimal layout ([fa310db](https://github.com/qiuweikangdev/keep-notes/commit/fa310db37042795f2e7cc3897c287f9f7cf977bc))
* allow dragging from compact header whitespace ([d9c44a9](https://github.com/qiuweikangdev/keep-notes/commit/d9c44a9239c823b3f9315f0eb34c1b37bb9b8914))
* clarify editor mode switch actions ([733381d](https://github.com/qiuweikangdev/keep-notes/commit/733381d92cdcbfc1f5b514098d322bcf447c1c99))
* constrain minimal workspace panel height ([9155f40](https://github.com/qiuweikangdev/keep-notes/commit/9155f4054c50edb20214336d9ee0d4fa33733814))
* disable push without pending commits ([4602c1f](https://github.com/qiuweikangdev/keep-notes/commit/4602c1fd216284eff4120f42f848b36f63679566))
* enforce minimal layout corner clipping ([b571a9b](https://github.com/qiuweikangdev/keep-notes/commit/b571a9b102f0b63be3aa5fd1f3248208d6498682))
* fix layout preview cards ([fe390e2](https://github.com/qiuweikangdev/keep-notes/commit/fe390e2b3d666fdfa0aee0d0be01636800580e94))
* fix recent folder row actions ([88b8bd2](https://github.com/qiuweikangdev/keep-notes/commit/88b8bd2a661fc1797ed475f541f43a8862858ac9))
* fix system theme preview icon ([7e296fb](https://github.com/qiuweikangdev/keep-notes/commit/7e296fbdb7c7f46398565b15d34f5e990bf7b531))
* handle empty minimal layout actions ([03cf49c](https://github.com/qiuweikangdev/keep-notes/commit/03cf49c7505d3a7a36241ae762f8f2fe3a13f398))
* hide minimal tab divider when menu is expanded ([c4f3471](https://github.com/qiuweikangdev/keep-notes/commit/c4f34717dfd969f3e6248d121899a528d572014a))
* improve rich text contrast and inline code consistency ([a6e2dd2](https://github.com/qiuweikangdev/keep-notes/commit/a6e2dd23b5d5be2c0a5c874638fe31d249798052))
* keep editor chrome opaque when adjusting opacity ([d0218d7](https://github.com/qiuweikangdev/keep-notes/commit/d0218d744e9d3461773e9075d7391f118dbba96a))
* keep title bar controls outside window drag regions ([9c05c27](https://github.com/qiuweikangdev/keep-notes/commit/9c05c27ef5e81969e8e231b9c6a9631463fe2630))
* lighten dark sidebar material ([5164643](https://github.com/qiuweikangdev/keep-notes/commit/51646430682952d4be2c759ef7c33dd4946931a5))
* lighten translucent sidebar in light theme ([25e1baf](https://github.com/qiuweikangdev/keep-notes/commit/25e1baf5ac027d9e036c00964ea639a025e964e6))
* preserve minimal layout corner radius ([b340dc3](https://github.com/qiuweikangdev/keep-notes/commit/b340dc3f443038750bc5d720f9d28b4bf961a236))
* preserve rich text markdown structure ([f011600](https://github.com/qiuweikangdev/keep-notes/commit/f011600b21f583aa9bd2073e44ee85c61f2dcf2c))
* preserve workspace corner clipping ([dba7e18](https://github.com/qiuweikangdev/keep-notes/commit/dba7e1846128fd4e237c25594018040f41fa15d9))
* refine classic deep dark sidebar ([bd7286b](https://github.com/qiuweikangdev/keep-notes/commit/bd7286bfdf9f32fed89bc01fcd4e96e884eac92a))
* refine layout preview styling ([90f8fd5](https://github.com/qiuweikangdev/keep-notes/commit/90f8fd5edae500bbc0643d93657feb3affbbbe64))
* refine minimal layout visuals ([b4e42b0](https://github.com/qiuweikangdev/keep-notes/commit/b4e42b0d6ad43481c0c5780dfc1f2f3230e6802f))
* refine theme selector presentation ([4aabe4d](https://github.com/qiuweikangdev/keep-notes/commit/4aabe4d340b5135b99213461e97d05c0e8a97941))
* remove minimal panel padding ([d7dbe6b](https://github.com/qiuweikangdev/keep-notes/commit/d7dbe6ba11efecb6817ca7814a26a0e232094522))
* remove minimal tab bar surfaces ([4606e6d](https://github.com/qiuweikangdev/keep-notes/commit/4606e6d2ec1caa590440911b159fc171452418f5))
* remove minimal workspace content corners ([f073a69](https://github.com/qiuweikangdev/keep-notes/commit/f073a69beb9ee33ba36d4d8666911c9bcce3019c))
* remove sidebar editor gap ([304b845](https://github.com/qiuweikangdev/keep-notes/commit/304b8456d7d7fac2d5880adbc937058bad3f07cf))
* scope inline code styling to minimal theme ([d0b2761](https://github.com/qiuweikangdev/keep-notes/commit/d0b276155b7528ce0ff42f907010607ce0a938be))
* show expanded file history navigation ([c0023e0](https://github.com/qiuweikangdev/keep-notes/commit/c0023e02c64d4ae4900da32fd6f6a5fc1544d7e8))
* show floating action without tabs ([60dbfee](https://github.com/qiuweikangdev/keep-notes/commit/60dbfeea79a1aa7c3f100aa94457ce978c8c928e))
* show floating scrollbars only when needed ([576052c](https://github.com/qiuweikangdev/keep-notes/commit/576052c3a4fe81e72b1072b59d237f0f92b81133))
* simplify empty state and stabilize hover icon ([80063f8](https://github.com/qiuweikangdev/keep-notes/commit/80063f8107677f3a5351f94c777e09c15b58a3fa))
* simplify minimal layout open method icon ([bd2ff2c](https://github.com/qiuweikangdev/keep-notes/commit/bd2ff2c3547b0dd252c9bdc4c07cf0fcf7f12436))
* soften minimal theme sidebar material ([fa26c08](https://github.com/qiuweikangdev/keep-notes/commit/fa26c087f39fb03ed14c4ab4f9dc158f1c9e6587))
* stabilize inline code input boundaries ([cb162f3](https://github.com/qiuweikangdev/keep-notes/commit/cb162f327d77cab190b8d14f8b9366be11fed827))
* stabilize sidebar actions and compact layout ([fa2860a](https://github.com/qiuweikangdev/keep-notes/commit/fa2860ab3a28475ea816d85fc935d8425c591e15))
* unify rounded application window ([b86a4c2](https://github.com/qiuweikangdev/keep-notes/commit/b86a4c2e988d7494d0179420405c0e5050626b48))


### Features

* add configurable themes and layouts ([fe45246](https://github.com/qiuweikangdev/keep-notes/commit/fe45246a8063a7bd472618be5e3e62483a84fc8e))
* add edit mode toggle to minimal layout menu ([91f7e80](https://github.com/qiuweikangdev/keep-notes/commit/91f7e809e3d6238798f36366174aef15f0faedbf))
* move tab actions into context menu ([e00c760](https://github.com/qiuweikangdev/keep-notes/commit/e00c760e558c2b718a78999b20840d1eca988a00))
* organize minimal layout actions menu ([83e688a](https://github.com/qiuweikangdev/keep-notes/commit/83e688a67d73d7a5000a979c4c9be1447dfdd1aa))
* refine themes and minimal layout ([0f8cb0d](https://github.com/qiuweikangdev/keep-notes/commit/0f8cb0dbc6d1601747f56a497e713678a4fb7598))
* streamline minimal layout actions ([6a806dd](https://github.com/qiuweikangdev/keep-notes/commit/6a806ddb4447c73a8be6778dacc508a6c2f5bee3))


## Commit Summary

- Compared with: v2.24.0
- Total commits: 54

# [2.24.0](https://github.com/qiuweikangdev/keep-notes/compare/v2.23.2...v2.24.0) (2026-09-11)


### Features

* add multi-language code highlighting ([a9e3c25](https://github.com/qiuweikangdev/keep-notes/commit/a9e3c257139591ce0b6639ceb64a6299e5fab5b1))
* open files in new tabs from tree ([6102d05](https://github.com/qiuweikangdev/keep-notes/commit/6102d0556eade50d07c793e3b76d5156baca759e))


### Performance Improvements

* optimize large document editor switching ([44969a3](https://github.com/qiuweikangdev/keep-notes/commit/44969a3185c3391df327de437613155653ad9577))
* reduce renderer syntax assets ([934d2a4](https://github.com/qiuweikangdev/keep-notes/commit/934d2a4b3116470b28df6cfe6e82c840562890a5))


## Commit Summary

- Compared with: v2.23.2
- Total commits: 4

## [2.23.2](https://github.com/qiuweikangdev/keep-notes/compare/v2.23.1...v2.23.2) (2026-09-09)


### Bug Fixes

* add shadow to floating editor window ([31ee139](https://github.com/qiuweikangdev/keep-notes/commit/31ee139ba899a325e25079bbc1924bf9111cef34))
* keep main window open when closing floating editor ([05cf133](https://github.com/qiuweikangdev/keep-notes/commit/05cf133581d78693d6458eba08e8970fac0590bc))
* preserve floating editor z-order ([060ca95](https://github.com/qiuweikangdev/keep-notes/commit/060ca9534655e02e37dc52764a522f314546f21e))
* show floating editor in taskbar ([9b372bd](https://github.com/qiuweikangdev/keep-notes/commit/9b372bd46632bac183a5e7bd817eeb1985214b5a))


## Commit Summary

- Compared with: v2.23.1
- Total commits: 4

## [2.23.1](https://github.com/qiuweikangdev/keep-notes/compare/v2.23.0...v2.23.1) (2026-09-08)


### Bug Fixes

* prevent window growth while dragging on high DPI Windows ([4e09e7c](https://github.com/qiuweikangdev/keep-notes/commit/4e09e7cd5b6a1e3037ce751af073c79ab8778b79))


## Commit Summary

- Compared with: v2.23.0
- Total commits: 1

# [2.23.0](https://github.com/qiuweikangdev/keep-notes/compare/v2.22.8...v2.23.0) (2026-09-08)


### Bug Fixes

* avoid macOS settings sidebar overlap ([286a3ee](https://github.com/qiuweikangdev/keep-notes/commit/286a3ee7c65c169c2d62c0415c65ca3a523a1488))
* enforce complete TypeScript checks before building ([46bb9a1](https://github.com/qiuweikangdev/keep-notes/commit/46bb9a164263818cc505f5ff552125f874fb9c9e))
* fix outline selection and colors ([9493eff](https://github.com/qiuweikangdev/keep-notes/commit/9493efff029a810f91aa33ee195982c9eb187bf4))
* keep floating editor menus from losing focus ([6d1009e](https://github.com/qiuweikangdev/keep-notes/commit/6d1009e2e2ac8b3eb8b6dc4dd1126a95dce3e6ac))
* keep main window hidden when closing floating editor ([15ca613](https://github.com/qiuweikangdev/keep-notes/commit/15ca613f2cdd5647271a58146432dfa923ee3deb))
* keep typing outside the inline code closing caret ([4b47b35](https://github.com/qiuweikangdev/keep-notes/commit/4b47b35e77d2b32f4248794b3a1cdda246815a53))
* make editor tabs accessible from the keyboard ([ccb2933](https://github.com/qiuweikangdev/keep-notes/commit/ccb2933add5cb363380fe99dfe4c2dd0b953d585))
* migrate floating editor sources during file moves ([b947789](https://github.com/qiuweikangdev/keep-notes/commit/b947789f2ad25451e284c2238fa9c7391e576621))
* normalize legacy notification config ([046bbcb](https://github.com/qiuweikangdev/keep-notes/commit/046bbcb774f726e3b57d702460bb5a711989d196))
* persist Markdown table column alignment changes ([50d5778](https://github.com/qiuweikangdev/keep-notes/commit/50d5778c78a449d47b1191b2de6786d3711ec144))
* preserve floating draft protection across mode switches ([7f13670](https://github.com/qiuweikangdev/keep-notes/commit/7f136702b49b568ac512ed49c83020594b35ad2d))
* preserve paragraph structure through Markdown round trips ([fb85af6](https://github.com/qiuweikangdev/keep-notes/commit/fb85af644dbe0dc88f2e69dbda7388f7c152da9a))
* preserve selected Markdown when indenting source ([0017098](https://github.com/qiuweikangdev/keep-notes/commit/00170983c5235e46e252b89d61ee86ec0d9c9478))
* prevent file tree flicker during search reveal ([8cf8ab5](https://github.com/qiuweikangdev/keep-notes/commit/8cf8ab5485b57cba3896d4a7c7e9415f95053971))
* restore sidebar collapse transitions ([27ff03f](https://github.com/qiuweikangdev/keep-notes/commit/27ff03fcdf8361a6927f8cd9d96ac66c166659d8))
* retain and retry failed floating editor saves ([3d1cf37](https://github.com/qiuweikangdev/keep-notes/commit/3d1cf37b85165285b428818b0c73013b01beae50))
* retain literal backticks when loading rich text ([0e1be86](https://github.com/qiuweikangdev/keep-notes/commit/0e1be869be2c5a3001e3c60b7c4e3632f9be819e))
* retain ordered list starts and nested continuation blocks ([e88516b](https://github.com/qiuweikangdev/keep-notes/commit/e88516b404f416fc43d506122d5f3fac88623ee2))
* smooth sidebar collapse animations ([9b2efc7](https://github.com/qiuweikangdev/keep-notes/commit/9b2efc729c7c2f7bc155f5e6a5a9db9e14664fb5))
* stop file renames when pending editor saves fail ([a2f7f35](https://github.com/qiuweikangdev/keep-notes/commit/a2f7f3587e6e7dcd1b24453786974743fd69c9b8))
* streamline tab and settings headers ([32b064d](https://github.com/qiuweikangdev/keep-notes/commit/32b064de11f260afb8b099bd29e0e33abcd720a3))
* synchronize file tree rows before reveal paint ([f3f8506](https://github.com/qiuweikangdev/keep-notes/commit/f3f85062efdcee21c49063a40a1b8ff22f244ad6))
* use native untitled close confirmation ([2ca9151](https://github.com/qiuweikangdev/keep-notes/commit/2ca91512d9ed38e01f0116a91229261a72df2bff))
* use reliable untitled close confirmation on Windows ([46dbac3](https://github.com/qiuweikangdev/keep-notes/commit/46dbac30dcbc141184a548385015a8166092f2ad))


### Features

* add Feishu notification push settings ([00c1003](https://github.com/qiuweikangdev/keep-notes/commit/00c1003ccf5359a21206bd7c846392be2ba0b21f))
* move settings to a route page and scope opacity to workspace ([35a14a7](https://github.com/qiuweikangdev/keep-notes/commit/35a14a724361aab3758943baab16e27fb3256a02))


## Commit Summary

- Compared with: v2.22.8
- Total commits: 27

## [2.22.8](https://github.com/qiuweikangdev/keep-notes/compare/v2.22.7...v2.22.8) (2026-09-04)


### Bug Fixes

* associate untitled editor tabs after save ([22a1cc2](https://github.com/qiuweikangdev/keep-notes/commit/22a1cc2c04415a81ec2788dab49527b5c9f29599))
* confirm before saving untitled tabs ([45b50ce](https://github.com/qiuweikangdev/keep-notes/commit/45b50ce7373cc663c5daa7f51b141141a1f8085d))
* preserve multiline Markdown line breaks ([912da3b](https://github.com/qiuweikangdev/keep-notes/commit/912da3be7460f150c605608828e4fc568e545d8b))
* switch sidebar to file tree when selecting workspace ([3ba17a4](https://github.com/qiuweikangdev/keep-notes/commit/3ba17a4fb82a191c41bf0267125885b65823189b))


## Commit Summary

- Compared with: v2.22.7
- Total commits: 4

## [2.22.7](https://github.com/qiuweikangdev/keep-notes/compare/v2.22.6...v2.22.7) (2026-08-31)


### Bug Fixes

* flush live rich edits before window close ([52680bb](https://github.com/qiuweikangdev/keep-notes/commit/52680bb078bae731b21f36cf5bdab6fc0ba0eb56))
* isolate find replacement undo by document ([5085fdd](https://github.com/qiuweikangdev/keep-notes/commit/5085fdd48fb5b0846275cfcbe728cdb1c2b19893))
* reconcile rich content before source mode ([57886f9](https://github.com/qiuweikangdev/keep-notes/commit/57886f9fc2f9c503e4c5ff0b53f2b02635ce646a))
* replace text from the latest rich snapshot ([953b906](https://github.com/qiuweikangdev/keep-notes/commit/953b906cecc2d904ee8bca31ef5b3310894ed008))
* save tabs through every close action ([a6b89bc](https://github.com/qiuweikangdev/keep-notes/commit/a6b89bc62a01d325296a4d27ba0eb0a9976d61fa))
* snapshot rich content before diff actions ([46d6352](https://github.com/qiuweikangdev/keep-notes/commit/46d63528b82b0f2894eda6cb7e1cd32adc6362e3))
* surface and retry rich serialization errors ([bdf1716](https://github.com/qiuweikangdev/keep-notes/commit/bdf17166e178037e2f38a83bc0badbabb1b554e4))


## Commit Summary

- Compared with: v2.22.6
- Total commits: 7

## [2.22.6](https://github.com/qiuweikangdev/keep-notes/compare/v2.22.5...v2.22.6) (2026-08-29)


### Bug Fixes

* keep rich paste responsive and outline-aware ([3dea3e1](https://github.com/qiuweikangdev/keep-notes/commit/3dea3e11a2b703d722e06e28d67a0ed9fe7659bb))
* preserve quick editor interaction timing ([c1d1eb1](https://github.com/qiuweikangdev/keep-notes/commit/c1d1eb1a7e36b44e1fe7ba3dee4b4bb30026676d))
* preserve rich editor clipboard formats ([67a1393](https://github.com/qiuweikangdev/keep-notes/commit/67a1393c90fb71098f9fba26facefb9c4c61ceff))
* prevent git remote operation timeouts ([066e7ab](https://github.com/qiuweikangdev/keep-notes/commit/066e7abc57e3ee90ccb013bc91dc9df57e439ae4))
* prevent stale rich surface during tab switch ([b6f877b](https://github.com/qiuweikangdev/keep-notes/commit/b6f877b3d85aeafe990b11c64d729ad5233e29e5))
* refresh outline after rich paste ([a8013be](https://github.com/qiuweikangdev/keep-notes/commit/a8013bea7304ec796c0699a12c408d423a2fe103))
* render diff content in electron ([94ba2b4](https://github.com/qiuweikangdev/keep-notes/commit/94ba2b4192ef544f30a1d028c70bc30eca605837))


## Commit Summary

- Compared with: v2.22.5
- Total commits: 7

## [2.22.5](https://github.com/qiuweikangdev/keep-notes/compare/v2.22.4...v2.22.5) (2026-08-28)


### Bug Fixes

* prevent rich paste placeholders leaking on undo ([ca6fc55](https://github.com/qiuweikangdev/keep-notes/commit/ca6fc55b8e0000e12fb578fc5be0b21b8a436a2b))
* sharpen light theme typography ([8b3a951](https://github.com/qiuweikangdev/keep-notes/commit/8b3a951fb5b98b9fa2ec1489189b6c42ef04e084))
* speed up git commit and push ([8691f96](https://github.com/qiuweikangdev/keep-notes/commit/8691f96478dd8f03fa667999867b1d77433e7978))
* stabilize rich editor caret hit testing ([1451202](https://github.com/qiuweikangdev/keep-notes/commit/14512029cc92c904560657ca1cb72e0647dff311))


## Commit Summary

- Compared with: v2.22.4
- Total commits: 4

## [2.22.4](https://github.com/qiuweikangdev/keep-notes/compare/v2.22.3...v2.22.4) (2026-08-26)


### Bug Fixes

* guard invalid table cell selections ([d065e97](https://github.com/qiuweikangdev/keep-notes/commit/d065e9784d3c0ee431bac3eb1e5274ec925ff738))
* preserve GFM table alignment ([bbb833f](https://github.com/qiuweikangdev/keep-notes/commit/bbb833f9d82aef9cb8fa4488c792e8c327fd9c65))
* preserve multiline code blocks when pasting rich text ([9abef73](https://github.com/qiuweikangdev/keep-notes/commit/9abef73ed0aa1901ab5a2d232e490858fc0ef78d))
* route editor events to owning windows ([6f2b228](https://github.com/qiuweikangdev/keep-notes/commit/6f2b228f25f25aac683887f931c6f2929bb52c24))
* route floating editors to their owner windows ([5285386](https://github.com/qiuweikangdev/keep-notes/commit/528538608926dfdbcac6e6f5c0874049d8a3da9d))


## Commit Summary

- Compared with: v2.22.3
- Total commits: 5

## [2.22.3](https://github.com/qiuweikangdev/keep-notes/compare/v2.22.2...v2.22.3) (2026-08-21)


### Bug Fixes

* align rich editor paste and markdown source ([97e5002](https://github.com/qiuweikangdev/keep-notes/commit/97e5002901bf7d2128f2b70a0ad5e03befccc573))
* preserve external table rows on paste ([6b63339](https://github.com/qiuweikangdev/keep-notes/commit/6b63339622f15fb43fe56120a10d1867a62d8878))
* preserve inline code caret boundaries after paste ([18d96fe](https://github.com/qiuweikangdev/keep-notes/commit/18d96fe9ec312cf2b75c0dfbcead1c73d0c9290f))
* show main window on startup ([5145a43](https://github.com/qiuweikangdev/keep-notes/commit/5145a432ed7bce39d2e6e40520f85da31634ef4a))
* stabilize inline code cursor positioning ([1f9a2d5](https://github.com/qiuweikangdev/keep-notes/commit/1f9a2d5fbd840655a73a130f26eef8f4ae371967))


## Commit Summary

- Compared with: v2.22.2
- Total commits: 5

## [2.22.2](https://github.com/qiuweikangdev/keep-notes/compare/v2.22.1...v2.22.2) (2026-08-15)


### Bug Fixes

* preserve markdown image urls ([3d6d331](https://github.com/qiuweikangdev/keep-notes/commit/3d6d3315984157fe07f79e9db693641dd8b115c8))


## Commit Summary

- Compared with: v2.22.1
- Total commits: 1

## [2.22.1](https://github.com/qiuweikangdev/keep-notes/compare/v2.22.0...v2.22.1) (2026-08-15)


### Bug Fixes

* align plain paragraph line breaks ([42c4846](https://github.com/qiuweikangdev/keep-notes/commit/42c48469b8065be94ed27d47dd1f8b24be7483b9))
* align settings and git dialog headers ([3c5fd2e](https://github.com/qiuweikangdev/keep-notes/commit/3c5fd2ed3b655d768e75767a136a602a27f016f5))
* clear editor tabs when switching workspaces ([2e0aa0c](https://github.com/qiuweikangdev/keep-notes/commit/2e0aa0c552a026a48e1819f330679519f81756c6))
* handle external code block paste ([0cacd45](https://github.com/qiuweikangdev/keep-notes/commit/0cacd450be4cd174e3a8a5b144ab1e75c2d3404b))
* keep active outline heading stable on hover ([d08da73](https://github.com/qiuweikangdev/keep-notes/commit/d08da73479eedff720bd3897c4e34a1ca71c4609))
* normalize markdown editor focus border ([161b7d0](https://github.com/qiuweikangdev/keep-notes/commit/161b7d089e05028e5566eb882be1f8cc9c6d64e6))
* preserve markdown source formatting after rich edits ([c001b4b](https://github.com/qiuweikangdev/keep-notes/commit/c001b4baed706438be8b16a284fb18c295f608d3))
* protect unsaved edits from external file updates ([6c41554](https://github.com/qiuweikangdev/keep-notes/commit/6c415541718bd4066abac19c4535cdda83b4f979))
* show uppercase markdown files ([60756a6](https://github.com/qiuweikangdev/keep-notes/commit/60756a6b30a741f5710673586320986138623c36))
* stabilize outline navigation highlight ([c04609c](https://github.com/qiuweikangdev/keep-notes/commit/c04609c56806e75e38c54b29665714191c629cab))


## Commit Summary

- Compared with: v2.22.0
- Total commits: 13

# [2.22.0](https://github.com/qiuweikangdev/keep-notes/compare/v2.21.0...v2.22.0) (2026-08-12)


### Bug Fixes

* keep pasted tables consistent across editor modes ([f63f05c](https://github.com/qiuweikangdev/keep-notes/commit/f63f05ce4194398b4ab998eaa1c8d84ea0329160))
* match rich editor block drag behavior ([a7cbb8b](https://github.com/qiuweikangdev/keep-notes/commit/a7cbb8bac01568cdbcc7b21b2d66026e8161fc28))
* preserve markdown table boundaries ([7592eb5](https://github.com/qiuweikangdev/keep-notes/commit/7592eb56744a357850fc51dfd6f7fd347a530f57))
* prevent editor drag and table handle errors ([25d0758](https://github.com/qiuweikangdev/keep-notes/commit/25d0758c6187ca0cf6a8156595ee3623ed17f6b5))


### Features

* open external markdown files in editor tabs ([4709ecf](https://github.com/qiuweikangdev/keep-notes/commit/4709ecffcb22502816e4ac2411913c3b56ffd76e))


## Commit Summary

- Compared with: v2.21.0
- Total commits: 5

# [2.21.0](https://github.com/qiuweikangdev/keep-notes/compare/v2.20.1...v2.21.0) (2026-08-09)


### Bug Fixes

* focus inline code at trailing edge ([834ff72](https://github.com/qiuweikangdev/keep-notes/commit/834ff72f3b54eeda094bf0da6db331d09d55440f))
* inline code state ([03f7d82](https://github.com/qiuweikangdev/keep-notes/commit/03f7d82cfaef27e61aa4be8444a5fea25289f8b5))
* persist large document edits when hidden ([d9694e0](https://github.com/qiuweikangdev/keep-notes/commit/d9694e0830f535ffdb46949583baf97984043f8a))
* preserve inline code selection state ([59e2d3a](https://github.com/qiuweikangdev/keep-notes/commit/59e2d3aa0e2cf6d0259ed5eeb125345a6cbac4c9))
* preserve scroll across external refresh paths ([09f3593](https://github.com/qiuweikangdev/keep-notes/commit/09f3593359b3e237023f815c89243a3a7cd1a635))
* preserve scroll on external file updates ([1e57416](https://github.com/qiuweikangdev/keep-notes/commit/1e57416f007dda0a6331ae9b3a3a91b5b73d1c13))
* prevent floating editor tab recreation ([a7f263e](https://github.com/qiuweikangdev/keep-notes/commit/a7f263eca81edc34b5972cf924722ff420718f95))
* protect deferred editor saves on close ([cc46202](https://github.com/qiuweikangdev/keep-notes/commit/cc46202022015768948ed7127a1170eba1b3e2a6))


### Features

* add resilient system tray support ([2ddcb64](https://github.com/qiuweikangdev/keep-notes/commit/2ddcb6491a2ed1b679da78da37dc801906029498))


### Performance Improvements

* batch large document serialization ([872ba07](https://github.com/qiuweikangdev/keep-notes/commit/872ba07910b3f54a9dfcb2b14e967982eacd5299))
* debounce large document serialization ([2c86059](https://github.com/qiuweikangdev/keep-notes/commit/2c8605995fb104ac30afcd4a7e14589147195f80))
* defer large rich editor exports ([2055055](https://github.com/qiuweikangdev/keep-notes/commit/205505514ae3e174e2cd5d61059af1f5d955334c))
* stabilize large document mode switching ([bdda435](https://github.com/qiuweikangdev/keep-notes/commit/bdda435191ec613bdb079931a13f4647c126cc1c))
* switch away from large documents promptly ([0855081](https://github.com/qiuweikangdev/keep-notes/commit/085508151ce04d2c6166a7d6ec28e7c7c6b04fb6))


## Commit Summary

- Compared with: v2.20.1
- Total commits: 16

## [2.20.1](https://github.com/qiuweikangdev/keep-notes/compare/v2.20.0...v2.20.1) (2026-08-01)


### Bug Fixes

* prevent stray list markers in editor ([312653c](https://github.com/qiuweikangdev/keep-notes/commit/312653c3ae39c8020dd431f37572e06e927312ff))


## Commit Summary

- Compared with: v2.20.0
- Total commits: 1

# [2.20.0](https://github.com/qiuweikangdev/keep-notes/compare/v2.19.9...v2.20.0) (2026-07-31)


### Bug Fixes

* align inline code horizontal spacing ([1f20fc7](https://github.com/qiuweikangdev/keep-notes/commit/1f20fc7d830e5207cc4fe08b72a3ad0c3f992516))
* improve inline code editing caret ([fbcbfd5](https://github.com/qiuweikangdev/keep-notes/commit/fbcbfd550464f1c6a57a46d77612bc97bb117a3d))
* improve inline code editing feedback ([dc75e5d](https://github.com/qiuweikangdev/keep-notes/commit/dc75e5d18bcbdf86edef9d8edaf532e3c4b74337))
* preserve inline code caret during vertical navigation ([00d289b](https://github.com/qiuweikangdev/keep-notes/commit/00d289ba7750a8f16b7a663823c000f702a88ff0))
* reduce settings dialog height ([3c42692](https://github.com/qiuweikangdev/keep-notes/commit/3c4269287e278c145cb4bb19bf08b4057eebf12a))
* refine Git confirmation dialog behavior ([d5b3ff2](https://github.com/qiuweikangdev/keep-notes/commit/d5b3ff27f4ab7e5853a79648ef619b3a76a41742))
* remove macOS floating editor border ([708399a](https://github.com/qiuweikangdev/keep-notes/commit/708399ad5879bf7f0fed2a49ead8fae336520a39))
* restore inline code appearance after boundary selection ([821075f](https://github.com/qiuweikangdev/keep-notes/commit/821075f284f13c4fd7685c9d70153d0b61e76a54))
* unify floating editor menu colors ([de4399a](https://github.com/qiuweikangdev/keep-notes/commit/de4399a745bf9356bb141c0500980edeb48b4567))


### Features

* improve Git operation panel experience ([0796243](https://github.com/qiuweikangdev/keep-notes/commit/0796243dd34917b296d9677f0753c8d581cf69ea))
* rename file tree items with enter ([7101c82](https://github.com/qiuweikangdev/keep-notes/commit/7101c826d2fd7e2bbb1130ba19dc143d18a2f85e))


## Commit Summary

- Compared with: v2.19.9
- Total commits: 14

## [2.19.9](https://github.com/qiuweikangdev/keep-notes/compare/v2.19.8...v2.19.9) (2026-07-28)


### Bug Fixes

* handle BlockNote table text paste ([548d7cb](https://github.com/qiuweikangdev/keep-notes/commit/548d7cb6e3f9b2d6aba352a8ac810573d5d8943c))
* preserve inline code closing boundary input ([94efc93](https://github.com/qiuweikangdev/keep-notes/commit/94efc935a323c99a2052cd38cfda1decf189b5f0))
* preserve internal table clipboard paste ([925d37c](https://github.com/qiuweikangdev/keep-notes/commit/925d37c2b257fcf6cdfd138fe17a8ee489bfc6fc))
* preserve quote blocks when pasting inline content ([bbd32c0](https://github.com/qiuweikangdev/keep-notes/commit/bbd32c049ead5cbe3f05a5f8e4925b4b530d83e0))
* restore markdown bare URL links ([754da0a](https://github.com/qiuweikangdev/keep-notes/commit/754da0ac633f7c5d4b92a8743a84fae22d6a9d63))


## Commit Summary

- Compared with: v2.19.8
- Total commits: 5

## [2.19.8](https://github.com/qiuweikangdev/keep-notes/compare/v2.19.7...v2.19.8) (2026-07-27)


### Bug Fixes

* isolate editor undo history by file ([f7b7e59](https://github.com/qiuweikangdev/keep-notes/commit/f7b7e59b46879d18d97abb602a608f0fc5f6d59f))
* keep reminder notifications visible ([63156b2](https://github.com/qiuweikangdev/keep-notes/commit/63156b220e14ab8a5447bf98f5a51ae712b8acca))
* preserve mixed rich content with code blocks ([4f3bdb6](https://github.com/qiuweikangdev/keep-notes/commit/4f3bdb6d66d3af5f2b91d81520f3559e70fcb6c6))
* prevent ime enter from confirming file names ([78ab15d](https://github.com/qiuweikangdev/keep-notes/commit/78ab15da1fb14b7a43b693a6207e82dadaf52a00))


## Commit Summary

- Compared with: v2.19.7
- Total commits: 4

## [2.19.7](https://github.com/qiuweikangdev/keep-notes/compare/v2.19.6...v2.19.7) (2026-07-26)


### Bug Fixes

* refine reminder notification behavior ([1bec798](https://github.com/qiuweikangdev/keep-notes/commit/1bec798f1e4674ef941c8d6f831085ab3cdc36a3))


## Commit Summary

- Compared with: v2.19.6
- Total commits: 1

## [2.19.6](https://github.com/qiuweikangdev/keep-notes/compare/v2.19.5...v2.19.6) (2026-07-26)


### Bug Fixes

* align inline code backspace behavior ([f39e3f4](https://github.com/qiuweikangdev/keep-notes/commit/f39e3f4ad51e921e9a4005b9c94d006a8a493e6b))
* prompt and save unlinked floating editor content ([3fd0412](https://github.com/qiuweikangdev/keep-notes/commit/3fd0412815cf770f29003df5a32bee74752be13f))
* restore desktop reminder notifications ([2f9346a](https://github.com/qiuweikangdev/keep-notes/commit/2f9346aee7df585bfd72a0c4cb2480a2a7cab53c))
* separate inline code boundary cursor ([664dee3](https://github.com/qiuweikangdev/keep-notes/commit/664dee3cb8857492b2ff6571dd30b3244ecf6488))


## Commit Summary

- Compared with: v2.19.5
- Total commits: 4

## [2.19.5](https://github.com/qiuweikangdev/keep-notes/compare/v2.19.4...v2.19.5) (2026-07-24)


### Bug Fixes

* preserve HTML tables when pasting into rich editors ([c17cd6b](https://github.com/qiuweikangdev/keep-notes/commit/c17cd6bae2803e969b8d13ff3f04fcb0747909f6))
* preserve mixed rich content when pasting ([7206842](https://github.com/qiuweikangdev/keep-notes/commit/720684283007061a9fdc3d5911c89fd11fc060bc))


## Commit Summary

- Compared with: v2.19.4
- Total commits: 2

## [2.19.4](https://github.com/qiuweikangdev/keep-notes/compare/v2.19.3...v2.19.4) (2026-07-23)


### Bug Fixes

* normalize monochrome code block weight ([e0152a6](https://github.com/qiuweikangdev/keep-notes/commit/e0152a6957485e8d1bd10e2c5dda88cfc0ffb544))
* refocus current file search input ([c802d8b](https://github.com/qiuweikangdev/keep-notes/commit/c802d8b447768dff7e494162e5d666469924f384))


## Commit Summary

- Compared with: v2.19.3
- Total commits: 2

## [2.19.3](https://github.com/qiuweikangdev/keep-notes/compare/v2.19.2...v2.19.3) (2026-07-23)


### Bug Fixes

* preserve multiline code block content ([65d8ddd](https://github.com/qiuweikangdev/keep-notes/commit/65d8dddb23200694ca6739c5e501257abf2a2f1f))
* preserve pasted markup across editor sync ([dc33655](https://github.com/qiuweikangdev/keep-notes/commit/dc33655a47c1dab3c125cf8b63840685771a256c))
* preserve staged changes in git operations ([b229220](https://github.com/qiuweikangdev/keep-notes/commit/b229220e85495e9d74fbf3a528bdf1a4e72e26a1))


## Commit Summary

- Compared with: v2.19.2
- Total commits: 3

## [2.19.2](https://github.com/qiuweikangdev/keep-notes/compare/v2.19.1...v2.19.2) (2026-07-23)


### Bug Fixes

* preserve multiline rich text source ([05c8d48](https://github.com/qiuweikangdev/keep-notes/commit/05c8d48eedd846c090f6122ecfba30dce843fc5f))


## Commit Summary

- Compared with: v2.19.1
- Total commits: 1

## [2.19.1](https://github.com/qiuweikangdev/keep-notes/compare/v2.19.0...v2.19.1) (2026-07-23)


### Bug Fixes

* preserve multiline code block paste ([8b3f0ba](https://github.com/qiuweikangdev/keep-notes/commit/8b3f0bac9e9655adacef171653eac727c6b75431))
* preserve pasted code and markdown structure ([88c4171](https://github.com/qiuweikangdev/keep-notes/commit/88c41717b61e640a590eef364b96f31a3addd6f3))
* preserve rich text markup line breaks ([5361f49](https://github.com/qiuweikangdev/keep-notes/commit/5361f499cbc7f555d8ea334055abb9cd122fa270))


## Commit Summary

- Compared with: v2.19.0
- Total commits: 3

# [2.19.0](https://github.com/qiuweikangdev/keep-notes/compare/v2.18.0...v2.19.0) (2026-07-22)


### Bug Fixes

* align quick editor toast styling ([1343356](https://github.com/qiuweikangdev/keep-notes/commit/134335669cd535f385afae0bc8c25e88a2314351))
* stabilize git panel loading ([d78f41b](https://github.com/qiuweikangdev/keep-notes/commit/d78f41bb62d07257a36fd7c049e3d44ad7f4bb1d))
* stabilize rename inputs and sync tabs ([9103b3c](https://github.com/qiuweikangdev/keep-notes/commit/9103b3cb8d1ea8829eec8d2c90e73844709098a0))
* unify quick editor outline behavior ([1c73921](https://github.com/qiuweikangdev/keep-notes/commit/1c73921aa69ad29c1883ef9fc341497cf03a20e4))


### Features

* enhance quick editor git actions ([e143138](https://github.com/qiuweikangdev/keep-notes/commit/e143138423d657ab74d4c121818663c1dc847a40))
* enlarge desktop app icon ([0ac4f15](https://github.com/qiuweikangdev/keep-notes/commit/0ac4f15a85d1c91c106ea01415ea35e45233e832))
* improve editor tab rename experience ([c7b9ba3](https://github.com/qiuweikangdev/keep-notes/commit/c7b9ba39bba42330b67fdb074a4b419db5526cb0))
* use temporary titles for saved drafts ([8296a13](https://github.com/qiuweikangdev/keep-notes/commit/8296a13a12a439975608e2d298ca69bbf587b646))


## Commit Summary

- Compared with: v2.18.0
- Total commits: 9

# [2.18.0](https://github.com/qiuweikangdev/keep-notes/compare/v2.17.0...v2.18.0) (2026-07-22)


### Bug Fixes

* keep export toast opaque ([c4dbf6d](https://github.com/qiuweikangdev/keep-notes/commit/c4dbf6d4746f9a9ca10f51a63c1775fa6be19a12))
* keep file tree drag border within row ([8ed9ca7](https://github.com/qiuweikangdev/keep-notes/commit/8ed9ca7e2103f83dda49874791a172ee62535474))


### Features

* align quick editor interactions ([f4d85cb](https://github.com/qiuweikangdev/keep-notes/commit/f4d85cba8caa0d92fcf5166b9cb2ba52cf56184f))
* redesign application icon ([f3ae17f](https://github.com/qiuweikangdev/keep-notes/commit/f3ae17f594c5cb5aca47ba288c6bb350c7334e2a))
* reveal linked quick editor file ([05b560a](https://github.com/qiuweikangdev/keep-notes/commit/05b560a05d2809a8e2867a2378b9e5f00249dc3c))


## Commit Summary

- Compared with: v2.17.0
- Total commits: 6

# [2.17.0](https://github.com/qiuweikangdev/keep-notes/compare/v2.16.0...v2.17.0) (2026-07-21)


### Bug Fixes

* address floating editor outline review ([208b1fa](https://github.com/qiuweikangdev/keep-notes/commit/208b1fa7c74827e29845f1d65a8559003bce33a7))
* align custom notification defaults ([9fb8c07](https://github.com/qiuweikangdev/keep-notes/commit/9fb8c071a2a093449c4b25b240c2f910bd68c19b))
* expand collapsed editor on vertical resize ([b4f24bc](https://github.com/qiuweikangdev/keep-notes/commit/b4f24bc2c6a7df067b01db055f469013d8e38a77))
* isolate find widget from window opacity ([8d47456](https://github.com/qiuweikangdev/keep-notes/commit/8d47456f46c513cdb56ef1f5ca4a1a43258f044e))
* prevent git operation lock contention ([99bd010](https://github.com/qiuweikangdev/keep-notes/commit/99bd010e9b9d07438dfb3a51076040f631850f34))
* prevent rich editor selection drag flicker ([98fd068](https://github.com/qiuweikangdev/keep-notes/commit/98fd0684a8f6c47f7e63de6e59765edaae1e0196))
* refine diff scrolling and partial staging display ([54a62e8](https://github.com/qiuweikangdev/keep-notes/commit/54a62e8cb69e28a4c1d8ac6279f34dbd1434e35b))
* refresh outline position when reopened ([2c717e6](https://github.com/qiuweikangdev/keep-notes/commit/2c717e6f320e005c98728503dd46056c39b7273a))
* remove focus ring from more menu trigger ([1bb029c](https://github.com/qiuweikangdev/keep-notes/commit/1bb029c341ed1ee4672d9fe5c22b69e2ed64133b))
* reuse prewarmed reminder editor window ([5b7ad55](https://github.com/qiuweikangdev/keep-notes/commit/5b7ad558ae4d84092bbbdc674babffcd1d7f24eb))
* separate quick editor resize thresholds ([f9d0580](https://github.com/qiuweikangdev/keep-notes/commit/f9d05805b560ed2a8081c2d050e38dbbe8a00243))
* separate staged and unstaged diffs ([59ffc3b](https://github.com/qiuweikangdev/keep-notes/commit/59ffc3b1f254b1d4b688ab895035f8260ca5a76a))
* silence startup shortcut conflicts ([ebb8553](https://github.com/qiuweikangdev/keep-notes/commit/ebb8553dbc5747311987224208a1758bb8751d8c))
* sync reminder window theme ([77ea345](https://github.com/qiuweikangdev/keep-notes/commit/77ea3455de32c0a489679fe66a8a15862b655804))


### Features

* add floating editor outline drawer ([0dfc293](https://github.com/qiuweikangdev/keep-notes/commit/0dfc2932a1ffb2aa0833e936be9a40903e5545f9))
* add floating editor outline menu ([2b26c27](https://github.com/qiuweikangdev/keep-notes/commit/2b26c2707a95dbf6a125d91cd04c157f5c0ba41d))
* enhance quick editor controls ([0c787b4](https://github.com/qiuweikangdev/keep-notes/commit/0c787b4e4fd8865e2fd1434ff7d0d5da52472a25))


## Commit Summary

- Compared with: v2.16.0
- Total commits: 26

# [2.16.0](https://github.com/qiuweikangdev/keep-notes/compare/v2.15.0...v2.16.0) (2026-07-19)


### Bug Fixes

* preserve editor scroll during quick editor sync ([30601a8](https://github.com/qiuweikangdev/keep-notes/commit/30601a84dc2bab3015abe09de39dc0d2701b3eff))


### Features

* add find and replace to quick editor ([ca7c937](https://github.com/qiuweikangdev/keep-notes/commit/ca7c937d003bc316f4376329d3232f98b645f354))


## Commit Summary

- Compared with: v2.15.0
- Total commits: 2

# [2.15.0](https://github.com/qiuweikangdev/keep-notes/compare/v2.14.0...v2.15.0) (2026-07-19)


### Bug Fixes

* harden quick editor collapse state ([8f9bd99](https://github.com/qiuweikangdev/keep-notes/commit/8f9bd9986cf3992a7aa94e50be696ad3315f508e))
* improve code block Python highlighting ([bb807a7](https://github.com/qiuweikangdev/keep-notes/commit/bb807a72823cfff7eece622a81fc69490cb7b359))
* keep code fence language separate ([1e8a484](https://github.com/qiuweikangdev/keep-notes/commit/1e8a484c8677226aecd326ae8e20ae643071b848))
* keep editor file drag highlight visible ([986d117](https://github.com/qiuweikangdev/keep-notes/commit/986d1176532385708d1d53c59689679067d6d666))
* persist linked floating editor changes ([c40e05d](https://github.com/qiuweikangdev/keep-notes/commit/c40e05d2cb105b3a8b7e2f4729d309325f18d422))
* preserve diff state when discarding changes ([d541432](https://github.com/qiuweikangdev/keep-notes/commit/d54143253dc37da6807d2e5aac7a05608c5576b3))
* preserve list markers in floating editor ([d1659c6](https://github.com/qiuweikangdev/keep-notes/commit/d1659c6109c5d3c8c2ab211fb1470113368d0cbc))
* prevent IME rename confirmation ([9b04a54](https://github.com/qiuweikangdev/keep-notes/commit/9b04a54dabf6a96cea337afcbbb50f3f80910c0f))
* refresh git status after discarding file changes ([f3c8cbd](https://github.com/qiuweikangdev/keep-notes/commit/f3c8cbd8e33d154dcd5767c95d4a2b43e982fa7e))
* unify mixed-script code block typography ([565933b](https://github.com/qiuweikangdev/keep-notes/commit/565933bdd93b24ae220ecf96b1c0f36678981e44))


### Features

* add hover scrollbar behavior to outline ([8e8487f](https://github.com/qiuweikangdev/keep-notes/commit/8e8487fd9ee2602e1a060b1e99dcf178716da4e5))
* add quick editor collapse animation ([7f2d584](https://github.com/qiuweikangdev/keep-notes/commit/7f2d58473b9f78c3f65b68bd8630e415530a5b14))
* add quick editor collapse control ([72db327](https://github.com/qiuweikangdev/keep-notes/commit/72db327996a62fb409be9fbe4e8b061d817d3b69))
* add recent folder search shortcuts ([f1fc625](https://github.com/qiuweikangdev/keep-notes/commit/f1fc625468de9dc03b2d4bfc83ad854ec018b7e2))
* expose quick editor collapse controls ([e028ea6](https://github.com/qiuweikangdev/keep-notes/commit/e028ea671f4f5f5b7a31f576a27578f5239251a1))
* remove desktop notification test control ([5db4167](https://github.com/qiuweikangdev/keep-notes/commit/5db416751f581f89449352314e6c1011300ceeae))


### Performance Improvements

* load file tree directories on demand ([e05218e](https://github.com/qiuweikangdev/keep-notes/commit/e05218e95039b84cdb45a0426bd9bc79732eb3b7))


## Commit Summary

- Compared with: v2.14.0
- Total commits: 38

# [2.14.0](https://github.com/qiuweikangdev/keep-notes/compare/v2.13.0...v2.14.0) (2026-07-17)


### Bug Fixes

* activate main window from reminder popup ([dae2f3f](https://github.com/qiuweikangdev/keep-notes/commit/dae2f3fb52763f21cf5729a7a9c3c9152059da43))
* make reminder shortcut reliable on startup ([5233e5a](https://github.com/qiuweikangdev/keep-notes/commit/5233e5ad71d3171213faa7699d8247cf98bf89a2))
* position floating reminder repeat menu ([02c14d7](https://github.com/qiuweikangdev/keep-notes/commit/02c14d7967ac3d4381e9843528a69e3977a5299c))
* resolve merge conflicts ([a9498eb](https://github.com/qiuweikangdev/keep-notes/commit/a9498eb81b14efb63bb54091aafdfd2933c63310))
* skip save prompt for synced floating editors ([cc851f2](https://github.com/qiuweikangdev/keep-notes/commit/cc851f2ab0d837687b4b8a6f5970889dcbc60378))
* stabilize editor search and code selection highlights ([3b00d0b](https://github.com/qiuweikangdev/keep-notes/commit/3b00d0beb138403a21d4429bf62680030565cb23))
* stabilize reminder floating window layout ([aac9477](https://github.com/qiuweikangdev/keep-notes/commit/aac9477ca61bba28d63766720989e20c0d220b68))
* sync floating editor content in real time ([0ca2a76](https://github.com/qiuweikangdev/keep-notes/commit/0ca2a76d9ff5c3904c01ea73eb1e14cb266943d3))
* transfer quick editor drafts reliably ([4cf38f5](https://github.com/qiuweikangdev/keep-notes/commit/4cf38f582407d5a6d0b2c17ed62f50945f94c9bd))
* unify move confirmation dialog ([24b494c](https://github.com/qiuweikangdev/keep-notes/commit/24b494c7af7a2299b4c959195e5feed5fe495199))
* update editor empty state placeholder ([a1c399d](https://github.com/qiuweikangdev/keep-notes/commit/a1c399dea4f2ea8459a93182799e51071284f7cf))


### Features

* add discard confirmation warning icon ([81fc141](https://github.com/qiuweikangdev/keep-notes/commit/81fc141b753e2e8f5b5da6a44916e53f95b72a67))
* add quick editor floating window ([f523ea6](https://github.com/qiuweikangdev/keep-notes/commit/f523ea6f2a9eb6f82278a9788fbcfbd8a397a63d))
* improve git file actions ([85a67c3](https://github.com/qiuweikangdev/keep-notes/commit/85a67c37b7b19770b41b3f0a2b522379da3708bf))
* improve reminder floating windows ([c0de14d](https://github.com/qiuweikangdev/keep-notes/commit/c0de14d49ac3cb02f711053dab3d55b2cdca0982))
* optimize reminder floating windows ([dfc3695](https://github.com/qiuweikangdev/keep-notes/commit/dfc36958ca68a1f8c85cd0f5c19efc6b7a5f7095))
* restore source tab from floating editor ([0f7c746](https://github.com/qiuweikangdev/keep-notes/commit/0f7c74630f1416c391450eee796a81a28359183b))
* support multiple quick editor windows ([f19d912](https://github.com/qiuweikangdev/keep-notes/commit/f19d912cb419cd888a0e2a583418590d8c0e6cdf))


## Commit Summary

- Compared with: v2.13.0
- Total commits: 26

# [2.13.0](https://github.com/qiuweikangdev/keep-notes/compare/v2.12.0...v2.13.0) (2026-07-16)


### Bug Fixes

* allow dialogs to resize beyond defaults ([d6971c5](https://github.com/qiuweikangdev/keep-notes/commit/d6971c530acc681a7a5318c8b818d5936a4723c4))
* avoid duplicate delete confirmation ([f45bd68](https://github.com/qiuweikangdev/keep-notes/commit/f45bd68ea5806c49db46025c8f33a957f60a1263))
* harden draft close save bridge ([af29ca6](https://github.com/qiuweikangdev/keep-notes/commit/af29ca649823f801e2655540d48a2d288552ebfe))
* improve code cursor and popover visibility ([c9b3302](https://github.com/qiuweikangdev/keep-notes/commit/c9b3302acc622c1a4b140486ca810263f6db99da))
* increase code block cursor contrast ([8ece722](https://github.com/qiuweikangdev/keep-notes/commit/8ece722fb53dad34f34ffbb0e01083c052b3285f))
* isolate window close state ([cf0ca29](https://github.com/qiuweikangdev/keep-notes/commit/cf0ca29ce9696acf0ca0baa3b697449c1bed1300))
* keep code block cursor visible ([c5c4ffe](https://github.com/qiuweikangdev/keep-notes/commit/c5c4ffe72cd3bdba742d009f1db3f6300de05b2d))
* preserve code block cursor focus ([d164908](https://github.com/qiuweikangdev/keep-notes/commit/d164908a75431394f40cb48a13a047e17e01d12d))
* preserve code cursor width across zoom ([47811f5](https://github.com/qiuweikangdev/keep-notes/commit/47811f54ccd3072983a3943385a34041632853b7))
* preserve edited untitled tabs ([981756c](https://github.com/qiuweikangdev/keep-notes/commit/981756c49bf162f70f1b2254c320dccac4ff8f05))
* preserve nested quote lists ([6ffa2bf](https://github.com/qiuweikangdev/keep-notes/commit/6ffa2bf61de5cf0b2dfcc7671d8e0c6436fe60cb))
* preserve parent quote side menu hover ([c16c54c](https://github.com/qiuweikangdev/keep-notes/commit/c16c54c831c47cdde42df6e2b6ec99e1f8b3f498))
* prevent git dialog drag offset ([2245e7c](https://github.com/qiuweikangdev/keep-notes/commit/2245e7cae7c5ff1b812a2214f6b8526c92e658f4))
* refine reminder editor backdrop and hover ([90cf386](https://github.com/qiuweikangdev/keep-notes/commit/90cf3860422d785ee2c4458e68cd3f46e6ac7e05))
* route file drops from rich editor panes ([fcb096e](https://github.com/qiuweikangdev/keep-notes/commit/fcb096ee56038c765aded221b20f9a5f8c8bff76))
* save untitled drafts before closing ([46a99e4](https://github.com/qiuweikangdev/keep-notes/commit/46a99e49de97ae71eee92c8fa3260dbbbdbd1eca))
* show cursor in empty code blocks ([f9dea24](https://github.com/qiuweikangdev/keep-notes/commit/f9dea24fda4eec6d0119afe3142c36379886a3dd))
* stabilize block drag targets across editor surfaces ([4c10bfc](https://github.com/qiuweikangdev/keep-notes/commit/4c10bfcc16d5566098225f11db07f30024004298))
* track dirty drafts across tabs ([a77b341](https://github.com/qiuweikangdev/keep-notes/commit/a77b34158f81b741624732d407d44694f1a223d9))
* validate close save snapshots ([956f50a](https://github.com/qiuweikangdev/keep-notes/commit/956f50a1e8bc27e126fd0b8eb52d47b46c6064e7))


### Features

* file tree sort ([87597e6](https://github.com/qiuweikangdev/keep-notes/commit/87597e6cd439594a293301d6a5872c69874dfe99))
* make settings dialog responsive ([3be1158](https://github.com/qiuweikangdev/keep-notes/commit/3be1158ef46cde6bef111f0ebd56c3a480c2c283))
* move deleted files to system trash ([e61b381](https://github.com/qiuweikangdev/keep-notes/commit/e61b38113210f1a906a50f55ab0c486444d49e21))
* optimize git pop-up ([8e7ba8b](https://github.com/qiuweikangdev/keep-notes/commit/8e7ba8ba387dd7c1b01c694f6f726db15ef7ff6a))
* resize and drag git dialog ([1f724ff](https://github.com/qiuweikangdev/keep-notes/commit/1f724fff0c7bd5adb76950093fc023194b62cb6f))
* share dialog drag and resize behavior ([962aac9](https://github.com/qiuweikangdev/keep-notes/commit/962aac9d1f8db4901717cfb409565ecfde3cbbd1))


## Commit Summary

- Compared with: v2.12.0
- Total commits: 44

# [2.12.0](https://github.com/qiuweikangdev/keep-notes/compare/v2.11.0...v2.12.0) (2026-07-14)


### Bug Fixes

* animate file tree scrollbar on hover ([d2c471c](https://github.com/qiuweikangdev/keep-notes/commit/d2c471cb63de96e60c60171898f4d2568eb56e08))
* enable file tree scrollbar interaction ([bb571d5](https://github.com/qiuweikangdev/keep-notes/commit/bb571d5fd90b16f8976360f8166f4bf9bed860c7))
* fade out file tree scrollbar ([627bb84](https://github.com/qiuweikangdev/keep-notes/commit/627bb84d119d8c5b60991d6100ea231197efc16e))
* hide root search result paths ([cf91fd3](https://github.com/qiuweikangdev/keep-notes/commit/cf91fd309b09487d086a1f6841102d595f48f41c))
* improve tree name conflict feedback ([b822579](https://github.com/qiuweikangdev/keep-notes/commit/b8225797e20a42f1d108d2a515d93ae03144759d))
* improve window zoom controls ([53676da](https://github.com/qiuweikangdev/keep-notes/commit/53676da7aece48e9d70410320d837537019a7b5c))
* prevent code block theme flicker ([c738b82](https://github.com/qiuweikangdev/keep-notes/commit/c738b82d2bd494c678e7dac60e0da678c16fc350))
* prevent git panel loading flicker ([5437a44](https://github.com/qiuweikangdev/keep-notes/commit/5437a443e37dfe2e9db76c45b9b27ed9ca398c56))
* prevent rich editor opacity ghosting ([7bfe2a1](https://github.com/qiuweikangdev/keep-notes/commit/7bfe2a14f479a72a0c9a5761e8210aa74a056acd))
* render git panel above editor ([9454e54](https://github.com/qiuweikangdev/keep-notes/commit/9454e54f8445d6db16480531446d7109d8379f39))
* render global search above editor ([234e50e](https://github.com/qiuweikangdev/keep-notes/commit/234e50e9766b8e86ac4cbe105da75cf0326e02e1))
* reset editor state after full-document deletion ([9b41eab](https://github.com/qiuweikangdev/keep-notes/commit/9b41eab77a04b34fa7c02d2bce4eadd53a413c35))
* restore rich editor transparency ([56978dd](https://github.com/qiuweikangdev/keep-notes/commit/56978dde0d3f302ad1c70cd00356d2ffb4e56f5e))
* show sidebar divider while resizing ([d1b39de](https://github.com/qiuweikangdev/keep-notes/commit/d1b39dea9534082c7161f01ece6e625193b7c574))
* stabilize editor panel divider ([2f92f23](https://github.com/qiuweikangdev/keep-notes/commit/2f92f23c8447c9a12cae67175b7d7b4bc002c905))
* sync outline activation with editor viewport ([a468c15](https://github.com/qiuweikangdev/keep-notes/commit/a468c15ef0ef933f0a00f6f25323c675dd63c7ab))
* theme diff viewer empty surface ([81db5cd](https://github.com/qiuweikangdev/keep-notes/commit/81db5cd50968639e5b21cce37dcdff22ad7bd2af))
* toast portal ([356200b](https://github.com/qiuweikangdev/keep-notes/commit/356200b2f48989a60bbd0de574729669581bf742))


### Features

* git panel icon ([3ea9bf6](https://github.com/qiuweikangdev/keep-notes/commit/3ea9bf6862e621e8165b697c42b95bd0263a05dc))
* optimize editor tab operations ([ff72ba1](https://github.com/qiuweikangdev/keep-notes/commit/ff72ba13dc82609c58a38df0144c5358e93889c1))
* show git footer operation loading ([cd5eff0](https://github.com/qiuweikangdev/keep-notes/commit/cd5eff0f3cfa43749402fd4816e1cd5a52c58fca))


## Commit Summary

- Compared with: v2.11.0
- Total commits: 27

# [2.11.0](https://github.com/qiuweikangdev/keep-notes/compare/v2.10.0...v2.11.0) (2026-07-13)


### Bug Fixes

* align reminder editor controls ([49ecb25](https://github.com/qiuweikangdev/keep-notes/commit/49ecb255fb312f5e84f9a1c423602be9a77f3e6d))
* align rich editor text widths ([87e94dd](https://github.com/qiuweikangdev/keep-notes/commit/87e94dd3a5091c866f5175d463ac53cef44c5302))
* decouple docked diff panel state ([db69a8f](https://github.com/qiuweikangdev/keep-notes/commit/db69a8f660e4b80910f623e8a9ccd97c210ff54c))
* deduplicate strict mode rich editors ([3bd792c](https://github.com/qiuweikangdev/keep-notes/commit/3bd792c93433a1c556afecf473a2c79b0f888383))
* harden persistent rich session lifecycle ([1b0baf7](https://github.com/qiuweikangdev/keep-notes/commit/1b0baf7526b6c3038989cedf2d93dfe9e4442451))
* harden rich session lifecycle ([473d1c2](https://github.com/qiuweikangdev/keep-notes/commit/473d1c2878df7fc3b99c40acd426daa91b566b14))
* isolate outline navigation by pane ([406f5bc](https://github.com/qiuweikangdev/keep-notes/commit/406f5bc0bcb3de23a1f1ad9d8beffa5bcc349040))
* isolate rich pane selections ([5f4eca5](https://github.com/qiuweikangdev/keep-notes/commit/5f4eca52a35cdd67f5b6b06302463193b197f49a))
* isolate split pane editor interactions ([a512bbd](https://github.com/qiuweikangdev/keep-notes/commit/a512bbd7773cd6515b94d169532b32e63eaf3ca6))
* normalize line endings in diff comparison ([ab9ce77](https://github.com/qiuweikangdev/keep-notes/commit/ab9ce778a3688fa55ce0413aa1c3045bd8d4f840))
* preserve editor instances across panel splits ([6c83307](https://github.com/qiuweikangdev/keep-notes/commit/6c83307a27ed018592589f60fc211cac42503e00))
* preserve file tree scroll position ([b80d3c4](https://github.com/qiuweikangdev/keep-notes/commit/b80d3c48b21c7f9eefb03664b06c6b8c9cbfdbb0))
* preserve nested overlay interactions ([361be71](https://github.com/qiuweikangdev/keep-notes/commit/361be71e0c0eee9e97224cac9e4120c8ce24b733))
* preserve rich pane activation state ([11a6e3f](https://github.com/qiuweikangdev/keep-notes/commit/11a6e3f217697bab65190deddae652821abe0544))
* prevent editor pane flicker during switching ([0be3b08](https://github.com/qiuweikangdev/keep-notes/commit/0be3b080fbcf20e4e5f567c45c7dd5ee402314a0))
* prevent panel resize from capturing scrollbar ([b4b25c8](https://github.com/qiuweikangdev/keep-notes/commit/b4b25c893e77bcb6bf3de493a4c73f402abfc0fc))
* share virtual preview theme observation ([b29a9c4](https://github.com/qiuweikangdev/keep-notes/commit/b29a9c402fa08bf7ae45073eb2545f61e58506af))
* stabilize rich editor pane interactions ([4021e9d](https://github.com/qiuweikangdev/keep-notes/commit/4021e9d990fabbff9c81b96b70521a1643189328))
* stabilize virtual rich preview interactions ([5e60f66](https://github.com/qiuweikangdev/keep-notes/commit/5e60f662eafb70282b32109cdba6fd1a59db5e2e))
* track mark-only rich block changes ([ac6cb00](https://github.com/qiuweikangdev/keep-notes/commit/ac6cb00c678a6364fb3d13e205fba3c0bf30c14f))
* unify rich editor punctuation and list markers ([b478693](https://github.com/qiuweikangdev/keep-notes/commit/b4786930319162bdbdf5b6e342bac217efd2e7b5))


### Features

* activate passive rich panes on first input ([176b35a](https://github.com/qiuweikangdev/keep-notes/commit/176b35a9fd5696a7de26a038046b647dd3844300))
* add rich document pane runtime ([b633b97](https://github.com/qiuweikangdev/keep-notes/commit/b633b973866adb77afa02cbf0f305ffa282ac774))
* cache changed rich preview blocks ([e67aebd](https://github.com/qiuweikangdev/keep-notes/commit/e67aebdf716b123121da804bc964149733f9ad06))
* host one rich editor session per document ([3ffb218](https://github.com/qiuweikangdev/keep-notes/commit/3ffb21852c9a5afc15ceac4f5a129525e1b04e81))
* manage rich document sessions by path ([b22744d](https://github.com/qiuweikangdev/keep-notes/commit/b22744dec0d20c560deb2df4d1c9750f27796404))
* render virtual rich document previews ([da94831](https://github.com/qiuweikangdev/keep-notes/commit/da94831e4d4581be20fa75976df9d217e5400759))
* share rich sessions across split panes ([e159552](https://github.com/qiuweikangdev/keep-notes/commit/e1595526cec2cf4993edc700908dbac53071a3be))
* state performance optimization ([372493e](https://github.com/qiuweikangdev/keep-notes/commit/372493e060fe155786a53ac82cded785e6e3e6e1))
* sync outline with editor scrolling ([79f2a73](https://github.com/qiuweikangdev/keep-notes/commit/79f2a7304a551e570c5dddc1ad08389e5a6ab139))


### Performance Improvements

* bound rich caret position lookup ([aa3cc5e](https://github.com/qiuweikangdev/keep-notes/commit/aa3cc5e65081aa3f60155f67ef30de136684cab6))
* defer large diff computation ([5bcf599](https://github.com/qiuweikangdev/keep-notes/commit/5bcf599388d693f497754917309c1a21e7407131))
* improve large document editor responsiveness ([37375ff](https://github.com/qiuweikangdev/keep-notes/commit/37375ffa475153f3ea058749e5561da8b5f08409))
* keep editor actions responsive ([62b2872](https://github.com/qiuweikangdev/keep-notes/commit/62b2872b7aecdf984c5cb94d1da97882296de24a))
* keep editor visible during file switches ([9cad403](https://github.com/qiuweikangdev/keep-notes/commit/9cad4033992b4979796c8a5b671eb95ba522e675))
* keep large document splits responsive ([f3f0dfa](https://github.com/qiuweikangdev/keep-notes/commit/f3f0dfa94b2387d7c5d4cb20ab022bafdb040e65))
* remove split panel cap and visible sync churn ([4508f5c](https://github.com/qiuweikangdev/keep-notes/commit/4508f5cfaf758abd32b73b070ce02b8f2a1ec9ee))
* stabilize rich panes and virtual previews ([0401b52](https://github.com/qiuweikangdev/keep-notes/commit/0401b526c40f7481a3871555da5658f32a6ab1de))


## Commit Summary

- Compared with: v2.10.0
- Total commits: 41

# [2.10.0](https://github.com/qiuweikangdev/keep-notes/compare/v2.9.3...v2.10.0) (2026-07-12)


### Bug Fixes

* focus code blocks from line gutters ([1396f02](https://github.com/qiuweikangdev/keep-notes/commit/1396f02a5aa0c1165e51b696a8052fce7432e298))
* keep reminder editor open when custom repeat closes ([3e375ae](https://github.com/qiuweikangdev/keep-notes/commit/3e375aee0fbfd45e8fb8e8caff25e7d067fa9147))
* normalize bash code block label ([b84c8f3](https://github.com/qiuweikangdev/keep-notes/commit/b84c8f3234d360181624b96d3506bc3d59e8bd42))
* preserve granular editor undo history ([9dba66f](https://github.com/qiuweikangdev/keep-notes/commit/9dba66f65e170959aa519a7570bff5f95620f2c0))
* recover code block first line ([f7696ef](https://github.com/qiuweikangdev/keep-notes/commit/f7696ef1761c5360faae4233e647dd8e5ca6ecdd))
* reserve code block copy space ([6509a47](https://github.com/qiuweikangdev/keep-notes/commit/6509a4740436529db228e32655c01b308f634321))
* restore code block controls and focus ([14be15a](https://github.com/qiuweikangdev/keep-notes/commit/14be15a3747c6cc155cd9db88f5bdbfc2bd1ba80))
* validate code fence closings ([7498d1e](https://github.com/qiuweikangdev/keep-notes/commit/7498d1ef57aef2ca3720455f6cc8d3521f06f2c4))


### Features

* refine reminder list dialog ([0ad3828](https://github.com/qiuweikangdev/keep-notes/commit/0ad3828e32cd722b72eaa37bf969bb5eaf136f77))


## Commit Summary

- Compared with: v2.9.3
- Total commits: 13

## [2.9.3](https://github.com/qiuweikangdev/keep-notes/compare/v2.9.2...v2.9.3) (2026-07-08)


### Bug Fixes

* normalized unordered list markup ([75b93d0](https://github.com/qiuweikangdev/keep-notes/commit/75b93d00d5a271d51afbff8cdfd5149b44b583a0))


### Performance Improvements

* optimize editor performance for large documents ([fedec5d](https://github.com/qiuweikangdev/keep-notes/commit/fedec5d176940dfddca327fd6fcc7adf85e372da))


## Commit Summary

- Compared with: v2.9.2
- Total commits: 2

## [2.9.2](https://github.com/qiuweikangdev/keep-notes/compare/v2.9.1...v2.9.2) (2026-07-07)


### Bug Fixes

* editor list show ([8ef78e2](https://github.com/qiuweikangdev/keep-notes/commit/8ef78e2ae2bd18505732c1a647999c0034bcc5fe))


## Commit Summary

- Compared with: v2.9.1
- Total commits: 4

## [2.9.1](https://github.com/qiuweikangdev/keep-notes/compare/v2.9.0...v2.9.1) (2026-07-06)


### Bug Fixes

* editor inline code behavior ([a638b41](https://github.com/qiuweikangdev/keep-notes/commit/a638b410b0d48a2485983e32d789464c98539953))


## Commit Summary

- Compared with: v2.9.0
- Total commits: 3

# [2.9.0](https://github.com/qiuweikangdev/keep-notes/compare/v2.8.1...v2.9.0) (2026-07-05)


### Bug Fixes

* enable zoom keyboard shortcuts (Cmd+- / Cmd+=) ([1ab3ca9](https://github.com/qiuweikangdev/keep-notes/commit/1ab3ca930b2b04586dbc0954f57fef4620329d4e))
* preserve markdown list markers ([1ad3e01](https://github.com/qiuweikangdev/keep-notes/commit/1ad3e01854e925d0ca61651f1bdb2b984c95e1be))
* restore default appearance for mac notifications ([5197aaf](https://github.com/qiuweikangdev/keep-notes/commit/5197aafae3eb793afcd2e8d5944f313c19e3f9fb))


### Features

* automate semantic releases ([7b63e11](https://github.com/qiuweikangdev/keep-notes/commit/7b63e11bcbdf99332e308e49b7786901eb4b132b))


## Commit Summary

- Compared with: v2.8.1
- Total commits: 28
