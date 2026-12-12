/**
 * GRiD UP — Secret Livery Showcase Configuration
 * ---------------------------------------------------------------------------
 * Easily edit team names, sequence numbers, accent colours, copy, or image
 * paths here. All sections and the final fleet lineup are generated from
 * this configuration.
 *
 * NOTE: Reflects the actual vehicle renders supplied: the original blue/red/black
 * #64 Ferrari 296 GT3, plus the new generation MAIN (Acid Lime), RED, BLUE,
 * BLACK, PURPLE, and WHITE entries. Update or append entries below as needed.
 */

window.GRIDUP_LIVERY_CONFIG = {
    cars: [
        {
            id: 'ferrari-296',
            name: 'Ferrari 296 GT3',
            shortName: 'Ferrari 296',
            chassisLabel: 'Ferrari 296 GT3 · #64 GTD PRO',
            has360: true
        },
        {
            id: 'aston-vantage',
            name: 'Aston Martin Vantage GT3',
            shortName: 'Aston Vantage',
            chassisLabel: 'Aston Martin Vantage GT3 · #64 GTD PRO',
            has360: false
        },
        {
            id: 'audi-r8',
            name: 'Audi R8 LMS EVO',
            shortName: 'Audi R8',
            chassisLabel: 'Audi R8 LMS EVO · #64 GTD PRO',
            has360: false
        },
        {
            id: 'corvette',
            name: 'Corvette Z06 GT3.R',
            shortName: 'Corvette Z06',
            chassisLabel: 'Corvette Z06 GT3.R · #64 GTD PRO',
            has360: false
        },
        {
            id: 'mclaren-720s',
            name: 'McLaren 720S GT3',
            shortName: 'McLaren 720S',
            chassisLabel: 'McLaren 720S GT3 · #64 GTD PRO',
            has360: false
        },
        {
            id: 'nsx',
            name: 'Acura NSX GT3 EVO',
            shortName: 'Acura NSX',
            chassisLabel: 'Acura NSX GT3 EVO · #64 GTD PRO',
            has360: false
        },
        {
            id: 'p217',
            name: 'Dallara P217 LMP2',
            shortName: 'Dallara P217',
            chassisLabel: 'Dallara P217 LMP2 · #64 LMP2',
            has360: false
        }
    ],
    original: {
        id: 'original',
        sequence: '00',
        eyebrow: '00 // Origin Identity',
        heading: 'WHERE IT ALL BEGAN.',
        teamName: 'GRiD UP ORIGINAL',
        chassis: 'Ferrari 296 GT3 · #64 GTD PRO',
        accent: '#2563EB',
        accentRgb: '37, 99, 235',
        description: 'Before the new colours, there was one identity. The original GRiD UP livery. The foundation everything else was built on.',
        imageWebp: '../assets/liveries/gridup-original.webp',
        imageFallback: '../assets/liveries/gridup-original.png',
        imageAlt: 'Original GRiD UP Ferrari 296 GT3 #64 livery in blue, red, and carbon'
    },
    teams: [
        {
            id: 'main',
            sequence: '01',
            eyebrow: '01 // New Generation',
            teamName: 'GRiD UP MAIN',
            chassis: 'Ferrari 296 GT3 · #64 GTD PRO',
            accent: '#C8E62E',
            accentRgb: '200, 230, 46',
            tagline: 'The flagship evolution.',
            description: 'Matte carbon and brushed silver sharpened with high-visibility acid lime — the new flagship identity leading GRiD UP into 2026.',
            imageWebp: '../assets/liveries/gridup-main.webp',
            imageFallback: '../assets/liveries/gridup-main.png',
            imageAlt: 'GRiD UP Main Team Ferrari 296 GT3 #64 livery in matte carbon and acid lime',
            turntableFrames: ['front-right', 'right', 'rear-right', 'rear', 'left', 'front-left', 'front']
        },
        {
            id: 'red',
            sequence: '02',
            eyebrow: '02 // New Generation',
            teamName: 'GRiD UP RED',
            chassis: 'Ferrari 296 GT3 · #64 GTD PRO',
            accent: '#E23B36',
            accentRgb: '226, 59, 54',
            tagline: 'Built for the sharp end of the grid.',
            description: 'High-contrast crimson blades cut across matte carbon weave — an unmistakable silhouette built for multi-class traffic and night stints.',
            imageWebp: '../assets/liveries/gridup-red.webp',
            imageFallback: '../assets/liveries/gridup-red.png',
            imageAlt: 'GRiD UP Red Ferrari 296 GT3 #64 livery',
            turntableFrames: ['front-right', 'rear', 'rear-left', 'left', 'front-left']
        },
        {
            id: 'blue',
            sequence: '03',
            eyebrow: '03 // New Generation',
            teamName: 'GRiD UP BLUE',
            chassis: 'Ferrari 296 GT3 · #64 GTD PRO',
            accent: '#3B82F6',
            accentRgb: '59, 130, 246',
            tagline: 'Precision under endurance pressure.',
            description: 'Electric cobalt trim over stealth carbon and brushed silver — engineered for relentless pace across 6, 12, and 24-hour specials.',
            imageWebp: '../assets/liveries/gridup-blue.webp',
            imageFallback: '../assets/liveries/gridup-blue.png',
            imageAlt: 'GRiD UP Blue Ferrari 296 GT3 #64 livery',
            turntableFrames: ['front-right', 'right', 'rear-right', 'rear', 'rear-left', 'left', 'front-left', 'front']
        },
        {
            id: 'black',
            sequence: '04',
            eyebrow: '04 // New Generation',
            teamName: 'GRiD UP BLACK',
            chassis: 'Ferrari 296 GT3 · #64 GTD PRO',
            accent: '#94A3B8',
            accentRgb: '148, 163, 184',
            tagline: 'Pure carbon. Zero distraction.',
            description: 'Monochrome titanium pinstripes and exposed weave strip the livery back to raw motorsport intent.',
            imageWebp: '../assets/liveries/gridup-black.webp',
            imageFallback: '../assets/liveries/gridup-black.png',
            imageAlt: 'GRiD UP Black Ferrari 296 GT3 #64 livery',
            turntableFrames: ['front-right', 'right', 'rear-right', 'rear', 'left', 'front-left', 'front']
        },
        {
            id: 'purple',
            sequence: '05',
            eyebrow: '05 // New Generation',
            teamName: 'GRiD UP PURPLE',
            chassis: 'Ferrari 296 GT3 · #64 GTD PRO',
            accent: '#A66BDB',
            accentRgb: '166, 107, 219',
            tagline: 'The signature GRiD UP frequency.',
            description: 'Royal violet accents channel the core GRiD UP identity into a sharper, modern factory-grade endurance entry.',
            imageWebp: '../assets/liveries/gridup-purple.webp',
            imageFallback: '../assets/liveries/gridup-purple.png',
            imageAlt: 'GRiD UP Purple Ferrari 296 GT3 #64 livery',
            turntableFrames: ['front-right', 'right', 'rear-right', 'rear', 'rear-left', 'left', 'front-left', 'front']
        },
        {
            id: 'white',
            sequence: '06',
            eyebrow: '06 // New Generation',
            teamName: 'GRiD UP WHITE',
            chassis: 'Ferrari 296 GT3 · #64 GTD PRO',
            accent: '#E2E8F0',
            accentRgb: '226, 232, 240',
            tagline: 'Clean lines at full commitment.',
            description: 'Crisp pearl-white aero highlights frame the carbon bodywork for maximum contrast from dusk through sunrise.',
            imageWebp: '../assets/liveries/gridup-white.webp',
            imageFallback: '../assets/liveries/gridup-white.png',
            imageAlt: 'GRiD UP White Ferrari 296 GT3 #64 livery',
            turntableFrames: ['front-right', 'right', 'rear-right', 'rear', 'left', 'front-left', 'front']
        }
    ]
};
