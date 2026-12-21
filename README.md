<p align='center'>
  <img src="demo/demo.png" style="width: 80%">
</p>

# Website

My personal and minimalist website, live at [mariocao.com](https://mariocao.com).

Plain HTML, CSS and one script. Behind the text, `assets/js/field.js` runs a small
push-gossip simulation: a message leaves from the logo and spreads through about a
thousand nodes, a few of them crashed, lighting up the portrait as it passes. The
corner of the page reports how far it got. Click anywhere, or on the logo, to send
another.

Every push to `main` is published to GitHub Pages by `.github/workflows/pages.yml`.
To preview locally, run `python3 -m http.server` in this folder.
