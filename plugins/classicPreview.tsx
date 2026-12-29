import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter, Link } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { hydrateActivities } from '../src/core/hooks/useActivities';
import { ThemeProvider } from '../src/core/theme';
import { ThemePresetProvider } from '../src/core/themePreset';
import { THEME_PRESET } from '../src/core/config';
import Layout from '../src/themes/classic/components/Layout';
import YearsStat from '../src/themes/classic/components/YearsStat';
import useActivities from '../src/themes/classic/hooks/useActivities';
import getSiteMetadata from '../src/core/hooks/useSiteMetadata';

function Overview() {
  const { thisYear } = useActivities();
  const { siteTitle } = getSiteMetadata();
  return (
    <Layout>
      <div className="w-full lg:w-1/3">
        <h1 className="my-12 mt-6 text-5xl font-extrabold italic">
          <Link to="/">{siteTitle}</Link>
        </h1>
        <YearsStat year={thisYear} onClick={() => {}} />
      </div>
    </Layout>
  );
}

export function renderPreview(buffer: ArrayBuffer) {
  hydrateActivities(buffer);
  return {
    preset: THEME_PRESET,
    markup: renderToStaticMarkup(
      <ThemeProvider>
        <ThemePresetProvider>
          <HelmetProvider>
            <StaticRouter location="/">
              <Overview />
            </StaticRouter>
          </HelmetProvider>
        </ThemePresetProvider>
      </ThemeProvider>
    ),
  };
}
