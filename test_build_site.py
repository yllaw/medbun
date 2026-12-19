from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

BUILD = Path(__file__).resolve().parent / 'build_site.py'


class SiteTests(unittest.TestCase):
    def test_output_contains_only_site_files_and_the_reviewed_comparison(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / 'public'
            subprocess.run([sys.executable, BUILD, output], check=True)
            self.assertEqual({p.name for p in output.iterdir()},
                             {'index.html', 'style.css', 'copy.js', 'mark.svg', 'sitemap.xml'})
            page = (output / 'index.html').read_text()
            self.assertNotIn('@@PANELS@@', page)
            for i in range(4):
                self.assertEqual(page.count(f'id="metric-{i}"'), 1)
            self.assertEqual(page.count('class="bar bun"'), 16)
            self.assertEqual(page.count('class="bar node"'), 16)
            self.assertIn('<strong class="gain">1.51× Node</strong>', page)
            self.assertIn('<strong class="tie">Too close</strong>', page)
            self.assertIn('<b>437.2</b>', page)
            self.assertIn('<b>289.5</b>', page)

    def test_refuses_to_publish_unrelated_files(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            (output / 'private.txt').touch()
            result = subprocess.run([sys.executable, BUILD, output], capture_output=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertFalse((output / 'index.html').exists())
