// Googleフォントを、画面の表示を止めない形で読み込む。
// （インラインのonloadを使うとCSPで禁止できないため、外部ファイルにしている）
(function () {
  var l = document.createElement("link");
  l.rel = "stylesheet";
  l.href = "https://fonts.googleapis.com/css2?family=Shippori+Mincho:wght@500;600&family=Cormorant+Garamond:wght@500&family=Zen+Kaku+Gothic+New:wght@400&family=Inter:wght@400;600&display=swap";
  document.head.appendChild(l);
})();
