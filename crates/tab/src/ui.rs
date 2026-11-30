//! The web UI the server serves from `/`: the files of `ui/dist`, embedded
//! at compile time by `build.rs`.
//!
//! A path names an embedded file, or else gets `index.html`, since the UI
//! routes with the URL's hash. When the binary was built without `ui/dist`,
//! every such path gets a short page that says how to build the UI.

/// The files of `ui/dist`: each one's path relative to `dist/`, with `/`
/// between segments, and its bytes. Empty when the UI was not built.
const EMBEDDED: &[(&str, &[u8])] = include!(concat!(env!("OUT_DIR"), "/ui_assets.rs"));

/// The page served in place of the UI when the binary carries none.
pub const PLACEHOLDER: &str = "<!doctype html>
<html lang=\"en\">
<head><meta charset=\"utf-8\"><title>Tab: the UI was not built</title></head>
<body style=\"font-family: system-ui, sans-serif; max-width: 40rem; margin: 3rem auto; padding: 0 1rem\">
<h1>The UI was not built</h1>
<p>This <code>tab</code> binary was compiled without the web UI. The API
answers under <a href=\"/api/health\"><code>/api</code></a>.</p>
<p>To put the UI in the binary, build it, then build <code>tab</code> again:</p>
<pre>cd ui &amp;&amp; npm ci &amp;&amp; npm run build
cd .. &amp;&amp; cargo build -p tab</pre>
</body>
</html>
";

/// A set of UI files to serve.
#[derive(Debug, Clone, Copy)]
pub struct Ui {
    files: &'static [(&'static str, &'static [u8])],
}

impl Default for Ui {
    fn default() -> Self {
        Self::embedded()
    }
}

/// What the server answers for a path outside `/api`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Page {
    pub content_type: &'static str,
    pub cache_control: &'static str,
    pub body: &'static [u8],
}

impl Ui {
    /// The files built into this binary.
    pub fn embedded() -> Self {
        Self { files: EMBEDDED }
    }

    /// Other files, for tests.
    pub fn new(files: &'static [(&'static str, &'static [u8])]) -> Self {
        Self { files }
    }

    /// Whether these files are a built UI, with an `index.html`.
    pub fn is_built(&self) -> bool {
        self.file("index.html").is_some()
    }

    fn file(&self, name: &str) -> Option<&'static [u8]> {
        self.files
            .iter()
            .find(|(n, _)| *n == name)
            .map(|(_, bytes)| *bytes)
    }

    /// The page for a request path: the file it names, else `index.html`,
    /// else the placeholder.
    pub fn page(&self, path: &str) -> Page {
        let name = path.trim_start_matches('/');
        if !name.is_empty()
            && let Some(body) = self.file(name)
        {
            // Vite names the files under `assets/` by their content's hash,
            // so they never change; anything else may.
            let cache_control = if name.starts_with("assets/") {
                "public, max-age=31536000, immutable"
            } else {
                "no-cache"
            };
            return Page {
                content_type: content_type(name),
                cache_control,
                body,
            };
        }
        let body = self.file("index.html").unwrap_or(PLACEHOLDER.as_bytes());
        Page {
            content_type: "text/html; charset=utf-8",
            cache_control: "no-cache",
            body,
        }
    }
}

/// The content type of a file, by its extension.
pub fn content_type(name: &str) -> &'static str {
    let extension = name
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    match extension.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json",
        "webmanifest" => "application/manifest+json",
        "txt" => "text/plain; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BUILT: Ui = Ui {
        files: &[
            ("index.html", b"<html>tab</html>"),
            ("assets/index-abc.js", b"console.log(1)"),
            ("assets/index-abc.css", b"body{}"),
            ("favicon.svg", b"<svg/>"),
        ],
    };

    #[test]
    fn a_file_is_served_with_its_type() {
        let page = BUILT.page("/assets/index-abc.js");
        assert_eq!(page.body, b"console.log(1)");
        assert_eq!(page.content_type, "text/javascript; charset=utf-8");
        assert!(page.cache_control.contains("immutable"));
        assert_eq!(
            BUILT.page("/assets/index-abc.css").content_type,
            "text/css; charset=utf-8"
        );
        let icon = BUILT.page("/favicon.svg");
        assert_eq!(icon.content_type, "image/svg+xml");
        assert_eq!(icon.cache_control, "no-cache");
    }

    #[test]
    fn other_paths_get_the_index() {
        for path in ["/", "", "/p/tab/inbox", "/nope.js", "/assets/"] {
            let page = BUILT.page(path);
            assert_eq!(page.body, b"<html>tab</html>", "{path}");
            assert_eq!(page.content_type, "text/html; charset=utf-8");
        }
    }

    #[test]
    fn without_a_built_ui_the_placeholder_is_served() {
        for ui in [Ui::new(&[]), Ui::new(&[("assets/x.js", b"x")])] {
            assert!(!ui.is_built());
            let page = ui.page("/");
            assert_eq!(page.body, PLACEHOLDER.as_bytes());
            assert_eq!(page.content_type, "text/html; charset=utf-8");
        }
        assert!(BUILT.is_built());
        assert!(PLACEHOLDER.contains("npm run build"));
    }

    #[test]
    fn content_types_by_extension() {
        assert_eq!(content_type("a.HTML"), "text/html; charset=utf-8");
        assert_eq!(content_type("x.woff2"), "font/woff2");
        assert_eq!(content_type("noext"), "application/octet-stream");
    }
}
