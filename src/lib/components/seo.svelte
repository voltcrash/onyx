<script lang="ts">
  import { canonicalUrl, SITE_TITLE, SITE_DESCRIPTION, serializeJsonLd } from '#lib/site.ts';
  let { structuredData }: { structuredData: unknown } = $props();
  const image = canonicalUrl('/icons/icon-512.png');
</script>

<svelte:head>
  <title>{SITE_TITLE}</title>
  <meta name="description" content={SITE_DESCRIPTION} />
  <link rel="canonical" href={canonicalUrl('/')} />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="Onyx" />
  <meta property="og:locale" content="en_US" />
  <meta property="og:title" content={SITE_TITLE} />
  <meta property="og:description" content={SITE_DESCRIPTION} />
  <meta property="og:url" content={canonicalUrl('/')} />
  <meta property="og:image" content={image} />
  <meta property="og:image:width" content="512" />
  <meta property="og:image:height" content="512" />
  <meta property="og:image:alt" content="Onyx app icon" />
  <meta name="twitter:card" content="summary" />
  <meta name="twitter:title" content={SITE_TITLE} />
  <meta name="twitter:description" content={SITE_DESCRIPTION} />
  <meta name="twitter:image" content={image} />
  <meta name="twitter:image:alt" content="Onyx app icon" />
  {@html `<script type="application/ld+json">${serializeJsonLd(structuredData)}<\/script>`}
</svelte:head>
