/**
 * GRiD UP — Secret Livery Showcase Configuration
 * ---------------------------------------------------------------------------
 * Easily edit team names, sequence numbers, accent colours, copy, or image
 * paths here. All sections and the final fleet lineup are generated from
 * this configuration.
 *
 * NOTE: The 5 new team liveries reflect the actual vehicle renders supplied:
 * RED, BLUE, BLACK, PURPLE, and WHITE. If GREEN (#36A875) or GOLD (#D4B46B)
 * liveries are added later, simply update or append an entry below.
 */

window.GRIDUP_LIVERY_CONFIG = {
    original: {
        id: 'original',
        sequence: '00',
        eyebrow: '00 // Origin Identity',
        heading: 'WHERE IT ALL BEGAN.',
        teamName: 'GRiD UP ORIGINAL',
        chassis: 'Ferrari 296 GT3 · #64 GTD PRO',
        accent: '#C8E62E',
        accentRgb: '200, 230, 46',
        description: 'Before the new colours, there was one identity. The original GRiD UP livery. The foundation everything else was built on.',
        imageWebp: '../assets/liveries/gridup-original.webp',
        imageFallback: '../assets/liveries/gridup-original.png',
        imageAlt: 'Original GRiD UP Ferrari 296 GT3 #64 livery in matte carbon and acid lime'
    },
    teams: [
        {
            id: 'red',
            sequence: '01',
            eyebrow: '01 // New Generation',
            teamName: 'GRiD UP RED',
            chassis: 'Ferrari 296 GT3 · #64 GTD PRO',
            accent: '#E23B36',
            accentRgb: '226, 59, 54',
            tagline: 'Built for the sharp end of the grid.',
            description: 'High-contrast crimson blades cut across matte carbon weave — an unmistakable silhouette built for multi-class traffic and night stints.',
            imageWebp: '../assets/liveries/gridup-red.webp',
            imageFallback: '../assets/liveries/gridup-red.png',
            imageAlt: 'GRiD UP Red Ferrari 296 GT3 #64 livery'
        },
        {
            id: 'blue',
            sequence: '02',
            eyebrow: '02 // New Generation',
            teamName: 'GRiD UP BLUE',
            chassis: 'Ferrari 296 GT3 · #64 GTD PRO',
            accent: '#3B82F6',
            accentRgb: '59, 130, 246',
            tagline: 'Precision under endurance pressure.',
            description: 'Electric cobalt trim over stealth carbon and brushed silver — engineered for relentless pace across 6, 12, and 24-hour specials.',
            imageWebp: '../assets/liveries/gridup-blue.webp',
            imageFallback: '../assets/liveries/gridup-blue.png',
            imageAlt: 'GRiD UP Blue Ferrari 296 GT3 #64 livery'
        },
        {
            id: 'black',
            sequence: '03',
            eyebrow: '03 // New Generation',
            teamName: 'GRiD UP BLACK',
            chassis: 'Ferrari 296 GT3 · #64 GTD PRO',
            accent: '#94A3B8',
            accentRgb: '148, 163, 184',
            tagline: 'Pure carbon. Zero distraction.',
            description: 'Monochrome titanium pinstripes and exposed weave strip the livery back to raw motorsport intent.',
            imageWebp: '../assets/liveries/gridup-black.webp',
            imageFallback: '../assets/liveries/gridup-black.png',
            imageAlt: 'GRiD UP Black Ferrari 296 GT3 #64 livery'
        },
        {
            id: 'purple',
            sequence: '04',
            eyebrow: '04 // New Generation',
            teamName: 'GRiD UP PURPLE',
            chassis: 'Ferrari 296 GT3 · #64 GTD PRO',
            accent: '#A66BDB',
            accentRgb: '166, 107, 219',
            tagline: 'The signature GRiD UP frequency.',
            description: 'Royal violet accents channel the core GRiD UP identity into a sharper, modern factory-grade endurance entry.',
            imageWebp: '../assets/liveries/gridup-purple.webp',
            imageFallback: '../assets/liveries/gridup-purple.png',
            imageAlt: 'GRiD UP Purple Ferrari 296 GT3 #64 livery'
        },
        {
            id: 'white',
            sequence: '05',
            eyebrow: '05 // New Generation',
            teamName: 'GRiD UP WHITE',
            chassis: 'Ferrari 296 GT3 · #64 GTD PRO',
            accent: '#E2E8F0',
            accentRgb: '226, 232, 240',
            tagline: 'Clean lines at full commitment.',
            description: 'Crisp pearl-white aero highlights frame the carbon bodywork for maximum contrast from dusk through sunrise.',
            imageWebp: '../assets/liveries/gridup-white.webp',
            imageFallback: '../assets/liveries/gridup-white.png',
            imageAlt: 'GRiD UP White Ferrari 296 GT3 #64 livery'
        }
    ]
};
