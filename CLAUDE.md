# このフォークで守ること

詳細は、各項目の参照先を必要になったときに読む。

- リポジトリ全体の決まりは `AGENTS.md`(上流と共有)。このフォークの設計は `docs/01`〜`07`。
- この PC(asus)で重い作業をする前に、`docs/dev-machine.md` を読む。重い作業とは、型チェック、Cloud のテスト、ビルド、ブラウザでの画面確認、開発サーバーを 2 台立てること。メモリが尽きると earlyoom が Claude Code を止める。
- コミットを push する前の検査は、GitHub の CI ではなくこの PC で流す: `tools/dev/local-ci/run.sh`(`docs/dev-machine.md` の 6)。GitHub Actions の枠に限りがあるため。
