import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { motion } from 'framer-motion';

// --- Helper Functions ---

const toBase64 = file => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = () => resolve(reader.result);
    reader.onerror = error => reject(error);
});

const fetchWithRetry = (url, options, retries = 5, backoff = 1000) => {
    return new Promise((resolve, reject) => {
        const attempt = async (retryCount, delay) => {
            try {
                const response = await fetch(url, options);
                if (!response.ok) {
                    const errorData = await response.json().catch(() => ({}));
                    console.error('API Error:', errorData);
                    if (response.status === 429 && retryCount > 0) {
                        console.log(`Rate limited. Retrying in ${delay / 1000}s...`);
                        setTimeout(() => attempt(retryCount - 1, delay * 2), delay);
                    } else if (response.status === 401) {
                        reject(new Error(`API request failed with status 401: Unauthorized. Please ensure your API key is valid.`));
                    }
                    else {
                        reject(new Error(`API request failed with status ${response.status}: ${errorData.error?.message || 'Unknown error'}`));
                    }
                } else {
                    resolve(response.json());
                }
            } catch (error) {
                if (retryCount > 0) {
                    console.log(`Request failed. Retrying in ${delay / 1000}s...`, error);
                    setTimeout(() => attempt(retryCount - 1, delay * 2), delay);
                } else {
                    reject(error);
                }
            }
        };
        attempt(retries, backoff);
    });
};

const cropImage = (imageUrl, aspectRatio) => new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.src = imageUrl;
    img.onload = () => {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        let sourceX, sourceY, sourceWidth, sourceHeight;
        const originalWidth = img.width;
        const originalHeight = img.height;
        const originalAspectRatio = originalWidth / originalHeight;

        const [targetW, targetH] = aspectRatio.split(':').map(Number);
        const targetAspectRatio = targetW / targetH;

        if (originalAspectRatio > targetAspectRatio) {
            sourceHeight = originalHeight;
            sourceWidth = originalHeight * targetAspectRatio;
            sourceX = (originalWidth - sourceWidth) / 2;
            sourceY = 0;
        } else {
            sourceWidth = originalWidth;
            sourceHeight = originalWidth / targetAspectRatio;
            sourceY = (originalHeight - sourceHeight) / 2;
            sourceX = 0;
        }

        canvas.width = sourceWidth;
        canvas.height = sourceHeight;

        ctx.drawImage(img, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, sourceWidth, sourceHeight);
        resolve(canvas.toDataURL('image/png'));
    };
    img.onerror = (err) => reject(err);
});


const generateImageWithRetry = async (payload, totalAttempts = 3) => {
    let lastError;
    for (let attempt = 1; attempt <= totalAttempts; attempt++) {
        try {
            const apiKey = ""; // An empty key is correctly handled by the environment.
            const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image-preview:generateContent?key=${apiKey}`;
            
            const result = await fetchWithRetry(apiUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            
            const base64Data = result?.candidates?.[0]?.content?.parts?.find(p => p.inlineData)?.inlineData?.data;
            if (base64Data) {
                return `data:image/png;base64,${base64Data}`;
            }
            lastError = new Error("API returned no image data.");
            console.warn(`Attempt ${attempt}/${totalAttempts}: ${lastError.message}`);
        } catch (error) {
            lastError = error;
            console.error(`Attempt ${attempt}/${totalAttempts} failed:`, error);
        }
        if (attempt < totalAttempts) {
            const delay = 2500 * Math.pow(2, attempt - 1);
            console.log(`Waiting ${delay / 1000}s before next attempt...`);
            await new Promise(res => setTimeout(res, delay));
        }
    }
    throw new Error(`Image generation failed after ${totalAttempts} attempts. Last error: ${lastError?.message || 'Unknown error'}`);
};

const createSingleFramedImage = (imageUrl, cropRatio, labelText = null) => new Promise(async (resolve, reject) => {
    try {
        const croppedImgUrl = await cropImage(imageUrl, cropRatio);
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.src = croppedImgUrl;
        img.onload = () => {
            const canvas = document.createElement('canvas');
            const ctx = canvas.getContext('2d');
            const hasLabel = !!labelText;
            const sidePadding = img.width * 0.04;
            const topPadding = img.width * 0.04;
            let bottomPadding = img.width * 0.18;

            if(hasLabel) bottomPadding = img.width * 0.24;
            
            canvas.width = img.width + sidePadding * 2;
            canvas.height = img.height + topPadding + bottomPadding;

            ctx.fillStyle = '#111827';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(img, sidePadding, topPadding);

            if (hasLabel) {
                 const labelFontSize = Math.max(24, Math.floor(img.width * 0.08));
                 ctx.font = `700 ${labelFontSize}px Caveat, cursive`;
                 ctx.fillStyle = "rgba(255, 255, 255, 0.9)";
                 ctx.textAlign = 'center';
                 ctx.textBaseline = 'middle';
                 ctx.fillText(labelText, canvas.width / 2, img.height + topPadding + (bottomPadding - img.width * 0.1) / 2);
            }

            const fontSize = Math.max(12, Math.floor(img.width * 0.05));
            ctx.font = `600 ${fontSize}px Inter, sans-serif`;
            ctx.fillStyle = "rgba(255, 255, 255, 0.4)";
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText("Made with Gemini", canvas.width / 2, canvas.height - (img.width * 0.11));

            const nanoFontSize = Math.max(8, Math.floor(img.width * 0.035));
            ctx.font = `600 ${nanoFontSize}px Inter, sans-serif`;
            ctx.fillText("Edit your images with Nano Banana at gemini.google", canvas.width / 2, canvas.height - (img.width * 0.05));

            resolve(canvas.toDataURL('image/png'));
        };
        img.onerror = reject;
    } catch(err) {
        reject(err);
    }
});


const getModelInstruction = (template, prompt, options) => {
    const {
        // Custom
        customPromptText, genericCustomText, artisticStyleSelection,
        // Headshots
        headshotGenderStyle, headshotClothingType, headshotClothingColor, headshotCustomClothing,
        headshotBackground, headshotPose, isHeadshotCustomClothing,
        // Hair Styler
        hairGenderStyle, hairDecade, hairCustomStyle, isHairCustom, hairColors,
        // Impossible Pics
        impossibleCompanion,
        // Fantasy Avatar
        fantasyRace, fantasyClass, fantasyScenery,
        // Lookbook
        lookbookGender, lookbookPreset, lookbookCustom, isLookbookCustom,
        // Makeup
        makeupStyle, lipColor, eyeshadowColor, eyebrowStyle, skinTone, foundationBlush,
        // Tattoo
        tattooStyle, tattooSubject, tattooColor,
        // Mall Shoot
        mallShootDecade,
        // New Templates
        petBreed, moviePosterSelection, ageProgressionSelection,
        genderSwapSelection, seasonalLookSelection,
        // Nano Banana Sheet
        removeBackground, productType, mockupStyle, mockupBackground, mockupLighting,
        objectsToAddRemove, nanoFigurineSurface, nanoFigurineLighting,
        photographyStyle, toneVibe, cameraType, depthOfField, clothingStyle,
        numberOfImages, differentScenes, additionalDetails, combineStylePurpose, headshotLightingStyle,
    } = options;
    
    let instruction = '';

    const addCustomDetail = (baseInstruction) => {
        if (genericCustomText && template !== 'decades') {
            return `${baseInstruction} Additionally, incorporate this custom detail: "${genericCustomText}".`;
        }
        return baseInstruction;
    };

    switch (template) {
        case 'replace-background':
            instruction = `Replace the background of the person in the provided reference photo with a [NEW BACKGROUND STYLE]. The new background should be a ${removeBackground}. Keep the identity of the person and lighting and shadows natural.`;
            break;
        case 'high-end-product':
            instruction = `Turn the product in the provided reference photo into a high-end product mockup. The product is a ${productType} in a ${mockupStyle} style on a ${mockupBackground} background with ${mockupLighting} lighting.`;
            break;
        case 'add-remove-objects':
            instruction = `Add or remove objects. The instruction is: ${objectsToAddRemove}. The subject is the person in the provided reference photo.`;
            break;
        case 'nano-figurines':
            const figurineStyle = customizations['figurineStyle'] || 'LEGO';
            let figurineInstruction = '';
            if (figurineStyle === 'LEGO') {
                figurineInstruction = `a highly detailed and photorealistic LEGO minifigure. The person's likeness should be maintained as much as possible in the blocky LEGO style. The background is: ${nanoFigurineSurface}. The lighting is: ${nanoFigurineLighting}.`;
            } else if (figurineStyle === 'BubbleHead') {
                figurineInstruction = `a professional and photorealistic bobblehead figurine of the person with an oversized head. The background is: ${nanoFigurineSurface}. The lighting is: ${nanoFigurineLighting}.`;
            } else if (figurineStyle === 'Action Figure') {
                figurineInstruction = `a highly detailed and photorealistic action figure of the person with articulated joints. The background is: ${nanoFigurineSurface}. The lighting is: ${nanoFigurineLighting}.`;
            } else {
                 figurineInstruction = `a tiny hyper-realistic figurine of the person on a ${nanoFigurineSurface} with ${nanoFigurineLighting} lighting.`;
            }
             instruction = `The highest priority is to maintain the exact facial features and likeness of the person in the provided reference photo. Transform the person into ${figurineInstruction}.`;
            break;
        case 'visual-styles':
            instruction = `The highest priority is to maintain the exact facial features and likeness of the person in the provided reference photo, but artistically reinterpret them. Recreate the entire scene and the person in the unique artistic style of "${photographyStyle}". The final image should be a masterpiece in that style, and the person must still be clearly recognizable.`;
            break;
        case 'ultra-realistic-headshots':
             instruction = `Create a professional headshot of the person in the provided reference photo. The person should be wearing "${headshotClothingColor} ${headshotClothingType}". The background is a ${headshotBackground} with ${headshotLightingStyle} lighting. The person's pose should be "${headshotPose}". Keep the identity of the person.`;
            break;
        case 'swap-outfits':
            instruction = `Change the outfit of the person in the provided reference photo to a ${clothingStyle} clothing style while maintaining realistic body proportions. Keep the identity of the person.`;
            break;
        case 'character-consistency':
            instruction = `Keep the identity of the person in the provided reference photo consistent across multiple images. For this specific image, create a photorealistic portrait of the person in a different scene: ${prompt.base}. Do not alter their core facial structure.`;
            break;
        case 'restaurar-fotos':
            instruction = prompt.base;
            break;
        case 'combine-images':
            instruction = `Combine the person from the provided reference photo and the second provided image into a ${combineStylePurpose} composite with seamless lighting and shadows.`;
            break;
        case 'custom-prompt':
            return `The highest priority is to maintain the exact facial features and likeness of the person in the provided reference photo. Transform the image based on the following user-provided prompt, interpreting it creatively while preserving the person's identity. User's prompt: "${customPromptText}". Do not alter the person's core facial structure.`;
        
        case 'artisticStyle':
            instruction = `The highest priority is to maintain the exact facial features and likeness of the person in the provided reference photo. Recreate the photo, transforming the person and the entire scene into the following art style: "${artisticStyleSelection}". The final image should be a masterpiece in that style, but the person must still be clearly recognizable. For this specific image, show the character in this pose: ${prompt.base}. Do not alter the person's core facial structure.`;
            break;
        case 'decades':
            instruction = `The highest priority is to maintain the exact facial features, likeness, perceived gender, framing, and composition of the person in the provided reference photo. Keeping the original photo's composition, change the person's hair, clothing, and accessories, as well as the photo's background, to match the style of the ${prompt.id}. Do not alter the person's core facial structure.`;
            break;
        
        case 'impossibleSelfies':
            instruction = `The highest priority is to maintain the exact facial features, likeness, and perceived gender of the person in the provided reference photo. Place the person into a scene where they are posing next to ${impossibleCompanion}. Change their clothing, hair, and the background to realistically match the scene. The final image should look like a real photograph. Do not alter the person's core facial structure.`;
            break;
        
        case 'hairStyler': {
            const style = isHairCustom ? hairCustomStyle : `a popular ${hairGenderStyle} hairstyle from the ${hairDecade}`;
            instruction = `The highest priority is to maintain the exact facial features, likeness, and perceived gender of the person in the provided reference photo. Keeping the original photo's composition, style the person's hair to be a perfect example of: "${style}". Do not alter the person's core facial structure, clothing, or the background. For this image, show the hairstyle from this specific angle: ${prompt.base}.`;
            if (hairColors && hairColors.length > 0) {
                if (hairColors.length === 1) instruction += ` The hair color should be ${hairColors[0]}.`;
                else if (hairColors.length === 2) instruction += ` The hair should be a mix of two colors: ${hairColors[0]} and ${hairColors[1]}.`;
            }
            break;
        }

        case 'headshots': {
            const clothing = isHeadshotCustomClothing ? headshotCustomClothing : `${headshotClothingColor} ${headshotClothingType}`;
            let background = headshotBackground;
            if (headshotBackground === 'Forbes-style Cover') background = "a dark, professional background suitable for a Forbes magazine cover, with dramatic, high-contrast lighting.";
            let finalPose = prompt.base;
            if (headshotPose !== 'Default') finalPose = `${headshotPose}, ${prompt.base}`;
            instruction = `The highest priority is to maintain the exact facial features, likeness, and perceived gender of the person in the provided reference photo. Transform the image into a high-quality, professional headshot. The person should be wearing "${clothing}". Their pose should be: "${finalPose}". The background is: "${background}". Maintain the original hairstyle. The final image must be a well-lit, high-quality professional portrait. Do not alter the person's core facial structure.`;
            if (headshotBackground === 'Forbes-style Cover') instruction += ` The style should be exactly like a Forbes magazine cover photo, conveying confidence and success.`;
            break;
        }

        case 'mallShoot':
            instruction = `The highest priority is to maintain the exact facial features, likeness, and perceived gender of the person in the provided reference photo. Transform the image into a photo from a single ${mallShootDecade} mall photoshoot. For this specific photo, the person should be in ${prompt.base}. The person's hair, clothing, background, and lighting should all match the style of the chosen decade.`;
            break;
        
        case 'styleLookbook': {
            const clothing = isLookbookCustom ? lookbookCustom : lookbookPreset;
            instruction = `The highest priority is to maintain the exact facial features, likeness, and perceived gender of the person in the provided reference photo. Transform the image into a high-fashion lookbook photo. Create a unique, stylish ${lookbookGender} outfit that fits the description: "${clothing}". Place the person in ${prompt.base} in a suitable, fashionable setting. The person's hair and makeup should also complement the style. Each photo in the lookbook should feature a different outfit based on the style. Do not alter the person's core facial structure.`;
            break;
        }

        case 'figurines':
            instruction = `The highest priority is to maintain the exact facial features and likeness of the person in the provided reference photo. Transform the person into a miniature figurine based on the following description, placing it in a realistic environment: ${prompt.base}. The final image should look like a real photograph of a physical object. Do not alter the person's core facial structure.`;
            break;

        case 'fantasyAvatar':
             instruction = `The highest priority is to perfectly maintain the core facial features and unique likeness of the person in the provided reference photo, but artistically reinterpret them as a fantasy character. Transform them into a/an ${fantasyRace} ${fantasyClass}. Their armor and clothing should match their race and class. Place them in this setting: "${fantasyScenery}". The ears, hair, and skin tone should be adjusted to plausibly match the chosen race, but the fundamental facial identity—eye shape and color, nose, mouth, and unique facial structure—must be recognizably the same person. For this image, show the character in this pose: ${prompt.base}`;
             break;
        
        case 'maquiagem':
            instruction = `The highest priority is to maintain the exact facial features, likeness, and perceived gender of the person in the provided reference photo. Do not change their hair or clothing. Apply a professional, high-quality "${makeupStyle}" makeup look to their face. Key features: lipstick in "${lipColor}", eyeshadow in "${eyeshadowColor}", and eyebrows styled to be "${eyebrowStyle}". The makeup should look realistic and well-blended. For this image, show the person in this pose: ${prompt.base}. Do not alter the person's core facial structure.`;
            break;
        
        case 'tattooStudio':
            instruction = `The highest priority is to maintain the exact facial features, likeness, and perceived gender of the person in the provided reference photo. Realistically add a tattoo to the person's body. The tattoo style is "${tattooStyle}" and it is "${tattooColor}". The subject of the tattoo is: "${tattooSubject}". The final image should look like a real photograph of a tattooed person. For this image, show the person in this pose to best display the tattoo: ${prompt.base}. Do not alter the person's core facial structure.`;
            break;
        
        case 'petCompanion':
            instruction = `The highest priority is to maintain the exact facial features, likeness, and perceived gender of the person in the provided reference photo. Realistically add a friendly ${petBreed} to the scene with the person. The person's pose should be: "${prompt.base}". The lighting and environment should be consistent and natural. The final image should look like a real photograph of the person with their pet.`;
            break;
            
        case 'moviePosters':
            instruction = `The highest priority is to maintain the exact facial features and likeness of the person in the provided reference photo. Place the person as the main star in a movie poster. The style of the poster should be for a "${moviePosterSelection}" movie. Add dramatic lighting, appropriate background elements, and movie poster text elements (like a title and credits). The person's expression and clothing should match the genre. Do not alter the person's core facial structure.`;
            break;

        case 'ageProgression':
            instruction = `The highest priority is to maintain the exact facial features, likeness, and unique identity of the person in the provided reference photo. Subtly and realistically alter their appearance to make them appear ${ageProgressionSelection}. Focus on realistic signs of aging like skin texture and hair color, without changing their core facial structure. The final image should still be clearly recognizable as the same person.`;
            break;

        case 'genderSwap':
            if (genderSwapSelection === 'Feminine Presentation') {
                instruction = `The highest priority is to maintain the exact facial features and likeness of the person in the provided reference photo, ensuring they are still recognizable. Transform the person to have a feminine presentation. This should include adding realistic and well-applied makeup (lipstick, blush, eyeshadow), a feminine hairstyle, feminine clothing, and a graceful pose: "${prompt.base}". Subtly soften features like the jawline and brow, but do not alter their core facial structure.`;
            } else { // Masculine Presentation
                instruction = `The highest priority is to maintain the exact facial features and likeness of the person in the provided reference photo, ensuring they are still recognizable. Transform the person to have a masculine presentation. This should include adding realistic facial hair like a beard or stubble, a masculine hairstyle, masculine clothing, and a confident pose: "${prompt.base}". Subtly enhance features like the jawline and brow for a more angular look, but do not alter their core facial structure.`;
            }
            break;
            
        case 'seasonalLooks':
            instruction = `The highest priority is to maintain the exact facial features, likeness, and perceived gender of the person in the provided reference photo. Change the person's clothing, hair, and background to perfectly capture the essence of ${seasonalLookSelection}. The colors, lighting, and mood should all reflect the chosen season. Do not alter the person's core facial structure.`;
            break;

        default:
            instruction = `Create an image based on the reference photo and this prompt: ${prompt.base}`;
    }
    
    return addCustomDetail(instruction);
};

// --- Icons (Using SVG/Heroicons style) ---

const IconUpload = () => <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-10 h-10"><path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5m-13.5-9L12 3m0 0 4.5 4.5M12 3v13.5" /></svg>;
const IconSparkles = () => <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-6 h-6"><path strokeLinecap="round" strokeLinejoin="round" d="M9.813 15.904 9 18.75l-.813-2.846a4.5 4.5 0 0 0-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 0 0 3.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 0 0 3.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 0 0-3.09 3.09ZM18.259 8.715 18 9.75l-.259-1.035a3.375 3.375 0 0 0-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 0 0 2.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 0 0 2.456 2.456L21.75 6l-1.035.259a3.375 3.375 0 0 0-2.456 2.456ZM16.894 20.567 16.5 21.75l-.394-1.183a2.25 2.25 0 0 0-1.423-1.423L13.5 18.75l1.183-.394a2.25 2.25 0 0 0 1.423-1.423l.394-1.183.394 1.183a2.25 2.25 0 0 0 1.423 1.423l1.183.394-1.183.394a2.25 2.25 0 0 0-1.423 1.423Z" /></svg>;
const IconOptions = () => <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-6 h-6"><path strokeLinecap="round" strokeLinejoin="round" d="M12 6.75a.75.75 0 1 1 0-1.5.75.75 0 0 1 0 1.5ZM12 12.75a.75.75 0 1 1 0-1.5.75.75 0 0 1 0 1.5ZM12 18.75a.75.75 0 1 1 0-1.5.75.75 0 0 1 0 1.5Z" /></svg>;
const IconDownload = () => <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-5 h-5"><path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3" /></svg>;
const IconCamera = () => <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-6 h-6"><path strokeLinecap="round" strokeLinejoin="round" d="M6.827 6.175A2.31 2.31 0 0 1 5.186 7.23c-.38.054-.757.112-1.134.175C2.999 7.58 2.25 8.507 2.25 9.574V18a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18V9.574c0-1.067-.75-1.994-1.802-2.169a47.865 47.865 0 0 0-1.134-.175 2.31 2.31 0 0 1-1.64-1.055l-.822-1.316a2.192 2.192 0 0 0-1.736-1.039 48.776 48.776 0 0 0-5.232 0 2.192 2.192 0 0 0-1.736 1.039l-.821 1.316Z" /><path strokeLinecap="round" strokeLinejoin="round" d="M16.5 12.75a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0ZM18.75 10.5h.008v.008h-.008V10.5Z" /></svg>;
const IconPlus = () => <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-5 h-5"><path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" /></svg>;
const IconX = () => <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-5 h-5"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" /></svg>;
const IconBack = () => <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-5 h-5 mr-2"><path strokeLinecap="round" strokeLinejoin="round" d="M6.75 15.75 3 12m0 0 3.75-3.75M3 12h18" /></svg>;
const IconStartOver = () => <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-5 h-5 mr-2"><path strokeLinecap="round" strokeLinejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.648a10.975 10.975 0 0 1 1.485-3.64M3.75 15.75a2.25 2.25 0 0 1-1.5-2.25V12a2.25 2.25 0 0 1 1.5-2.25m4.693 9.404a9.75 9.75 0 0 0 5.487-16.593m1.066 12.06c.071.096.113.203.113.313m-1.077-.282a9.75 9.75 0 0 0-14.25-2.038" /></svg>;


// --- React Components ---

const Button = ({ children, onClick, disabled, primary = false, className = '' }) => {
    const baseClass = "px-6 py-2 rounded-md font-semibold tracking-wider uppercase transition-all duration-300 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center";
    const themeClass = primary ? "bg-yellow-400 text-black hover:bg-yellow-300" : "bg-transparent border border-gray-600 text-gray-300 hover:bg-gray-800 hover:text-white";
    return <button onClick={onClick} disabled={disabled} className={`${baseClass} ${themeClass} ${className}`}>{children}</button>;
};

const PhotoDisplay = ({ era, imageUrl, onDownload, onRegenerate, aspectRatio = '1:1', index=0, showLabel = true }) => {
    const [isMenuOpen, setIsMenuOpen] = useState(false);
    const menuRef = useRef(null);
    const context = useAppContext();
    const isPolaroid = aspectRatio === '1:1' && ['decades'].includes(context.template);

    useEffect(() => {
        const handleClickOutside = (event) => {
            if (menuRef.current && !menuRef.current.contains(event.target)) setIsMenuOpen(false);
        };
        document.addEventListener("mousedown", handleClickOutside);
        return () => document.removeEventListener("mousedown", handleClickOutside);
    }, []);

    const rotation = useMemo(() => {
        if (!isPolaroid) return 'rotate-0';
        const rotations = ['rotate-1', '-rotate-1', 'rotate-0.5', '-rotate-1.5'];
        return rotations[index % rotations.length];
    }, [index, isPolaroid]);

    const aspectClass = `aspect-[${aspectRatio.replace(':', '/')}]`;
    
    const containerClass = isPolaroid
        ? `relative group bg-gray-100 p-3 pb-12 shadow-xl transform transition-all duration-300 hover:shadow-2xl hover:scale-105 ${rotation}`
        : `relative group pb-4 bg-gray-900 rounded-xl shadow-lg transition-all duration-300 hover:shadow-2xl hover:scale-105`;

    const textClass = isPolaroid
        ? 'text-center mt-4 font-caveat text-3xl text-gray-900 absolute bottom-3 left-0 right-0'
        : 'text-center mt-3 text-lg font-semibold text-gray-300 px-3';

    return (
        <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }} className={containerClass}>
            <div className={`w-full overflow-hidden ${isPolaroid ? '' : 'rounded-t-xl'} ${aspectClass}`}>
                <img src={imageUrl} alt={`You in ${era}`} className="w-full h-full object-cover" />
            </div>
            {showLabel && <p className={textClass}>{era}</p>}
            <div className="absolute top-3 right-3 z-10" ref={menuRef}>
                <button onClick={() => setIsMenuOpen(!isMenuOpen)} className="p-2 rounded-full bg-black/60 text-white hover:bg-black/80 transition-colors backdrop-blur-sm shadow-lg" aria-label="Options"><IconOptions /></button>
                {isMenuOpen && (
                    <motion.div initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.1 }} className="absolute right-0 top-12 mt-2 w-48 origin-top-right bg-black/80 backdrop-blur-md rounded-lg shadow-2xl ring-1 ring-white/10 text-white text-sm flex flex-col p-1">
                        <span className="w-full text-left px-3 pt-2 pb-1 text-xs text-gray-500 uppercase tracking-wider">Actions</span>
                        <button onClick={() => { onRegenerate(); setIsMenuOpen(false); }} className="w-full text-left px-3 py-2 hover:bg-yellow-400/20 rounded-md transition-colors">Regenerate</button>
                        <div className="my-1 h-px bg-white/10"></div>
                        <span className="w-full text-left px-3 pt-1 pb-1 text-xs text-gray-500 uppercase tracking-wider">Download</span>
                        <button onClick={() => { onDownload(imageUrl, era, '1:1'); setIsMenuOpen(false); }} className="w-full text-left px-3 py-2 hover:bg-yellow-400/20 rounded-md transition-colors">Square (1:1)</button>
                        <button onClick={() => { onDownload(imageUrl, era, '9:16'); setIsMenuOpen(false); }} className="w-full text-left px-3 py-2 hover:bg-yellow-400/20 rounded-md transition-colors">Portrait (9:16)</button>
                    </motion.div>
                )}
            </div>
        </motion.div>
    );
};

const SkeletonLoader = ({ className }) => <div className={`animate-pulse bg-gray-800 ${className}`}></div>;

const LoadingCard = ({ era, aspectRatio = '1:1', showLabel = true }) => {
    const isPolaroid = aspectRatio === '1:1' && ['decades'].includes(useAppContext().template);
    const aspectClass = `aspect-[${aspectRatio.replace(':', '/')}]`;
    const containerClass = isPolaroid ? 'relative bg-gray-100 p-3 pb-12 shadow-md' : 'pb-4 bg-gray-900 rounded-xl shadow-md';
    
    return (
        <div className={containerClass}>
            <SkeletonLoader className={`w-full ${isPolaroid ? '' : 'rounded-t-xl'} ${aspectClass}`} />
            {isPolaroid && showLabel && <div className="absolute bottom-3 left-0 right-0 flex justify-center"><SkeletonLoader className="h-6 w-3/4 rounded-md bg-gray-300" /></div>}
            {!isPolaroid && showLabel && <div className="mt-3 flex justify-center"><SkeletonLoader className="h-5 w-1/2 rounded-md" /></div>}
            <div className="absolute inset-0 flex items-center justify-center"><div className="animate-spin rounded-full h-10 w-10 border-t-2 border-b-2 border-yellow-400"></div></div>
        </div>
    );
};

const ErrorCard = ({ era, onRegenerate, aspectRatio = '1:1', showLabel = true }) => {
     const isPolaroid = aspectRatio === '1:1' && ['decades'].includes(useAppContext().template);
     const aspectClass = `aspect-[${aspectRatio.replace(':', '/')}]`;
     const containerClass = isPolaroid ? 'relative group bg-gray-100 p-3 pb-12 shadow-md' : 'pb-4 bg-gray-900 rounded-xl shadow-md';
     const errorContainerClass = isPolaroid ? 'bg-gray-200 border-2 border-dashed border-red-500/50' : 'rounded-t-xl bg-gray-800 border-2 border-dashed border-red-500/50';
     const textClass = isPolaroid ? 'text-center mt-4 font-caveat text-3xl text-gray-900 absolute bottom-3 left-0 right-0' : 'text-center mt-3 text-lg font-semibold text-gray-300 px-3';

    return (
        <div className={`relative transition-all duration-500 ease-in-out group ${containerClass}`}>
            <div className={`flex flex-col items-center justify-center text-center p-4 w-full ${errorContainerClass} ${aspectClass}`}>
                <p className="text-red-400 font-medium mb-4">Generation failed</p>
                {onRegenerate && <Button onClick={onRegenerate} primary>Retry</Button>}
            </div>
            {showLabel && <p className={textClass}>{era}</p>}
        </div>
    );
};

const ErrorNotification = ({ message, onDismiss }) => {
    if (!message) return null;
    return (
        <div className="fixed top-5 left-1/2 z-50 w-full max-w-md p-4 bg-gray-900 border border-gray-700 text-gray-300 rounded-lg shadow-2xl flex items-center justify-between animate-fade-in-down" style={{ transform: 'translateX(-50%)' }}>
            <span>{message}</span>
            <button onClick={onDismiss} className="p-1 rounded-full hover:bg-gray-800 transition-colors ml-4">
                <IconX/>
            </button>
        </div>
    );
};

const CameraModal = ({ isOpen, onClose, onCapture }) => {
    const videoRef = useRef(null);
    const canvasRef = useRef(null);
    const streamRef = useRef(null);
    const [capturedImage, setCapturedImage] = useState(null);
    const [cameraError, setCameraError] = useState(null);

    const stopCamera = useCallback(() => {
        if (streamRef.current) {
            streamRef.current.getTracks().forEach(track => track.stop());
            streamRef.current = null;
        }
        if (videoRef.current) videoRef.current.srcObject = null;
    }, []);

    const startCamera = useCallback(async () => {
        if (videoRef.current) {
            setCameraError(null);
            try {
                stopCamera();
                const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1024 }, height: { ideal: 1024 }, facingMode: 'user' } });
                videoRef.current.srcObject = stream;
                streamRef.current = stream;
            } catch (err) {
                console.error("Error accessing camera:", err);
                setCameraError("Camera access denied. Please allow access in your browser settings.");
            }
        }
    }, [stopCamera]);

    useEffect(() => {
        if (isOpen && !capturedImage) startCamera();
        else stopCamera();
        return () => stopCamera();
    }, [isOpen, capturedImage, startCamera, stopCamera]);

    const handleCapture = () => {
        if (videoRef.current && canvasRef.current) {
            const video = videoRef.current;
            const canvas = canvasRef.current;
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            const context = canvas.getContext('2d');
            context.scale(-1, 1);
            context.drawImage(video, -canvas.width, 0, canvas.width, canvas.height);
            setCapturedImage(canvas.toDataURL('image/png'));
        }
    };

    const handleConfirm = () => { if (capturedImage) { onCapture(capturedImage); onClose(); } };
    const handleRetake = () => setCapturedImage(null);
    if (!isOpen) return null;

    return (
        <div className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center p-4">
             <motion.div initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.2 }} className="bg-gray-900 rounded-2xl p-6 border border-gray-700 shadow-2xl w-full max-w-2xl text-center relative">
                <h3 className="text-2xl font-semibold mb-4 text-white">Camera</h3>
                <div className="aspect-square bg-black rounded-lg overflow-hidden relative mb-4 flex items-center justify-center">
                    {cameraError ? <div className="p-4 text-red-400">{cameraError}</div> : (
                        <>
                            {capturedImage ? <img src={capturedImage} alt="Captured preview" className="w-full h-full object-cover" /> : <video ref={videoRef} autoPlay playsInline className="w-full h-full object-cover transform -scale-x-100"></video>}
                        </>
                    )}
                </div>
                <div className="flex justify-center gap-4">
                    {capturedImage ? (
                        <><Button onClick={handleRetake}>Retake</Button><Button onClick={handleConfirm} primary>Use Photo</Button></>
                    ) : <button onClick={handleCapture} disabled={!!cameraError} className="w-20 h-20 rounded-full bg-white border-4 border-gray-600 focus:outline-none focus:ring-4 focus:ring-yellow-400 transition-all hover:border-yellow-400 disabled:opacity-50 disabled:cursor-not-allowed"></button>}
                </div>
                <button onClick={onClose} className="absolute top-4 right-4 p-2 rounded-full bg-gray-800/70 text-white hover:bg-gray-700 transition-colors"><IconX/></button>
                <canvas ref={canvasRef} className="hidden"></canvas>
            </motion.div>
        </div>
    );
};

const RadioPill = ({ name, value, label, checked, onChange }) => (
    <label className={`cursor-pointer px-3 py-1.5 text-sm rounded-full transition-colors font-semibold ${checked ? 'bg-yellow-400 text-black' : 'bg-gray-800 hover:bg-gray-700 text-gray-300'}`}>
        <input type="radio" name={name} value={value} checked={checked} onChange={onChange} className="hidden" />{label}
    </label>
);

const TemplateCard = ({ id, name, icon, description, isSelected, onSelect }) => (
    <div onClick={() => onSelect(id)} className={`cursor-pointer p-4 rounded-xl border-2 transition-all duration-300 transform hover:scale-105 shadow-lg ${isSelected ? 'border-yellow-400 bg-yellow-900/20 ring-1 ring-yellow-400' : 'border-gray-700 bg-gray-900 hover:border-gray-600'}`}>
        <div className="text-2xl mb-2">{icon}</div>
        <h3 className="text-base font-semibold text-white">{name}</h3>
        <p className="text-xs text-gray-400 mt-1">{description}</p>
    </div>
);

const AppContext = React.createContext();
const useAppContext = () => React.useContext(AppContext);

const AppProvider = ({ children }) => {
    const [uploadedImage, setUploadedImage] = useState(null);
    const [uploadedImageTwo, setUploadedImageTwo] = useState(null);
    const [generatedImages, setGeneratedImages] = useState([]);
    const [isLoading, setIsLoading] = useState(false);
    const [error, setError] = useState(null);
    const fileInputRef = useRef(null);
    const fileInputRefTwo = useRef(null);
    const [isUploading, setIsUploading] = useState(false);
    const [isCameraOpen, setIsCameraOpen] = useState(false);
    const resultsRef = useRef(null);
    const [isDownloadingAlbum, setIsDownloadingAlbum] = useState(false);
    const [displayAspectRatio, setDisplayAspectRatio] = useState('1:1');
    const [template, setTemplate] = useState(null);
    const [customizations, setCustomizations] = useState({});

    const value = {
        uploadedImage, setUploadedImage, uploadedImageTwo, setUploadedImageTwo, generatedImages, setGeneratedImages, isLoading, setIsLoading,
        error, setError, fileInputRef, fileInputRefTwo, isUploading, setIsUploading, isCameraOpen, setIsCameraOpen,
        resultsRef, isDownloadingAlbum, setIsDownloadingAlbum, displayAspectRatio, setDisplayAspectRatio,
        template, setTemplate, customizations, setCustomizations
    };

    return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

const App = () => (
    <AppProvider>
        <MainContent />
    </AppProvider>
);

const MainContent = () => {
    const ctx = useAppContext();
    const {
        uploadedImage, setUploadedImage, uploadedImageTwo, setUploadedImageTwo, generatedImages, setGeneratedImages, isLoading, setIsLoading,
        error, setError, fileInputRef, fileInputRefTwo, isUploading, setIsUploading, isCameraOpen, setIsCameraOpen, resultsRef, isDownloadingAlbum,
        setIsDownloadingAlbum, displayAspectRatio, setDisplayAspectRatio, template, setTemplate, customizations, setCustomizations
    } = ctx;
    
    const themes = useMemo(() => ({
        'replace-background': { name: 'Substituir Fundo', icon: '🏙️', description: 'Troque o fundo da sua foto.',
            prompts: [
                { id: '1', base: 'with a tropical forest background' },
                { id: '2', base: 'with a modern office background' },
                { id: '3', base: 'with a snowy mountains background' }
            ],
            fields: [
                 { label: 'Novo Fundo', name: 'removeBackground', type: 'text', placeholder: 'Ex: um fundo de praia' },
            ],
        },
        'high-end-product': { name: 'Mockups de Produto', icon: '🛍️', description: 'Crie mockups de produtos profissionais.',
            prompts: [
                { id: '1', base: 'with a solid background' },
                { id: '2', base: 'with a gradient background' },
                { id: '3', base: 'with an urban background' }
            ],
            fields: [
                { label: 'Tipo de Produto', name: 'productType', type: 'text', placeholder: 'Ex: garrafa de água' },
                { label: 'Estilo', name: 'mockupStyle', type: 'text', placeholder: 'Ex: minimalista, cyberpunk' },
                { label: 'Tipo de Fundo', name: 'mockupBackground', type: 'select', options: ['Sólido', 'Gradiente', 'Cenário Urbano', 'Cenário Natural'] },
                { label: 'Estilo de Iluminação', name: 'mockupLighting', type: 'select', options: ['Natural', 'Estúdio', 'Dramática', 'Suave'] },
            ],
        },
        'add-remove-objects': { name: 'Adicionar/Remover Objetos', icon: '🖼️', description: 'Adicione ou remova objetos da sua foto.',
            prompts: [
                { id: '1', base: 'add a dog' },
                { id: '2', base: 'remove the backpack' },
                { id: '3', base: 'add a coffee cup' }
            ],
            fields: [
                { label: 'Objetos para adicionar ou remover', name: 'objectsToAddRemove', type: 'text', placeholder: 'Ex: adicionar um cachorro, remover a mochila' },
            ],
        },
        'nano-figurines': { name: 'Nano Figurines', icon: '🤸', description: 'Transforme-se em uma pequena figura.',
            prompts: [
                { id: '1', base: 'on a table' },
                { id: '2', base: 'in a plant pot' },
                { id: '3', base: 'on a shelf' }
            ],
            fields: [
                { label: 'Estilo da Figura', name: 'figurineStyle', type: 'select', options: ['Estatueta Hiper-realista', 'LEGO', 'BubbleHead', 'Action Figure'] },
                { label: 'Superfície', name: 'nanoFigurineSurface', type: 'text', placeholder: 'Ex: uma mesa, um chão' },
                { label: 'Estilo de Iluminação', name: 'nanoFigurineLighting', type: 'select', options: ['Natural', 'Estúdio', 'Dramática', 'Suave'] },
            ],
        },
        'visual-styles': { name: 'Estilos Visuais', icon: '🎨', description: 'Aplique estilos artísticos à sua foto.',
            prompts: [
                { id: '1', base: 'com um fundo borrado' },
                { id: '2', base: 'com um foco nítido' },
                { id: '3', base: 'em estilo de pintura' }
            ],
            fields: [
                { label: 'Estilo Artístico', name: 'photographyStyle', type: 'select', options: ['Pintura a óleo', 'Aquarela', 'Abstrato Cubista', 'Caricatura com traços exagerados', 'Estilo Pop Art', 'Estilo Lowbrow', 'Comics Cartoon', 'Ilustração Vetorial'] },
            ],
        },
        'ultra-realistic-headshots': { name: 'Headshots Ultra-Realistas', icon: '👤', description: 'Crie headshots de alta qualidade.',
            prompts: [
                { id: '1', base: 'com pose confiante' },
                { id: '2', base: 'com pose amigável' },
                { id: '3', base: 'com pose séria' }
            ],
            fields: [
                { label: 'Tipo de Roupa', name: 'headshotClothingType', type: 'select', options: ['Terno de negócios', 'Blazer e camiseta', 'Camisa social', 'Blusa de gola alta', 'Vestido de negócios'] },
                { label: 'Cor da Roupa', name: 'headshotClothingColor', type: 'text', placeholder: 'Ex: Azul marinho, Cinza' },
                { label: 'Fundo', name: 'headshotBackground', type: 'select', options: ['Estúdio Neutro', 'Estúdio Quente', 'Estúdio Escuro', 'Fundo de Escritório', 'Fundo de Tijolos', 'Cenário Urbano', 'Cor Sólida (com gradiente sutil)', 'Branco Minimalista'] },
                { label: 'Pose', name: 'headshotPose', type: 'select', options: ['Confiante (braços cruzados)', 'Amigável (sorrindo)', 'Séria (olhando para a câmera)', 'Pensativa (olhando para o lado)', 'Casual (mão no queixo)'] },
                { label: 'Estilo de Iluminação', name: 'headshotLightingStyle', type: 'select', options: ['Suave', 'Natural', 'Alto Contraste', 'Lateral', 'Anel de Luz'] },
            ],
        },
        'swap-outfits': { name: 'Trocar Roupas', icon: '👕', description: 'Troque a roupa na sua foto.',
            prompts: [
                { id: '1', base: 'com um estilo de rua' },
                { id: '2', base: 'com um terno de negócios' },
                { id: '3', base: 'com um vestido de noite' }
            ],
            fields: [
                { label: 'Estilo de Roupa', name: 'clothingStyle', type: 'text', placeholder: 'Ex: estilo de rua, terno de negócios' },
            ],
        },
        'character-consistency': { name: 'Consistência do Personagem', icon: '👯', description: 'Mantenha a mesma pessoa em várias fotos.',
            prompts: [], // This will be dynamically generated
            fields: [
                { label: 'Cenas Diferentes (separadas por vírgula)', name: 'differentScenes', type: 'textarea', placeholder: 'Ex: praia, cidade, floresta' },
            ],
        },
        'restaurar-fotos': { name: 'Restaurador de Fotos', icon: '📷', description: 'Restaure fotos danificadas ou antigas.',
            prompts: [
                { id: 'P&B', base: 'Restore this photograph to museum-quality standards by meticulously repairing all scratches, tears, folds, water damage, and missing details. Apply professional Ilford black and white film aesthetic with dramatic high contrast - deep, rich blacks and crisp, bright whites with well-defined midtones. Enhance skin texture definition to show natural pores, fine lines, and character details. Sharpen eyes significantly to make them the focal point with clear iris patterns and natural catchlight. Preserve the original composition, lighting direction, and authentic period atmosphere without adding modern elements or altering subject identity. Maintain film grain texture characteristic of analog Ilford photography.' },
                { id: 'Colorida', base: 'Professionally restore this photograph by eliminating all damage including scratches, creases, stains, and deterioration. Transform into full-color using Kodak Ektachrome film characteristics with saturated, vivid colors and enhanced contrast. Apply realistic skin tones with warm undertones and detailed texture showing natural pores and facial characteristics. Make eyes strikingly sharp and vibrant with clear iris definition and natural highlights. Enhance color saturation for clothing, backgrounds, and objects while maintaining period-appropriate color palettes. Preserve original lighting, shadows, and authentic atmosphere without adding contemporary elements or changing subject appearance. Achieve the distinctive Ektachrome look with rich, punchy colors and excellent shadow detail.' },
                { id: 'Sépia', base: 'Expertly restore this photograph by repairing all physical damage, scratches, fading, and missing portions to archival quality. Apply classic sepia tone colorization using hex color #704214 as the dominant warm brown hue with natural tonal variations from light cream highlights to deep chocolate shadows. Create enhanced contrast with well-defined separation between light and dark areas. Render skin texture with fine detail showing natural character and aging. Sharpen eyes to be the most compelling feature with clear definition and appropriate sepia-toned highlights. Maintain authentic vintage atmosphere and original composition while ensuring the sepia treatment enhances rather than obscures facial features and important details. Achieve the timeless elegance of professional sepia photography with rich, warm contrast.' }
            ],
            fields: []
        },
        'combine-images': { name: 'Combinar Imagens', icon: '🤝', description: 'Combine duas imagens em uma.',
            prompts: [
                { id: '1', base: 'em uma colagem artística' },
                { id: '2', base: 'em uma fusão de cenário' },
                { id: '3', base: 'em um pôster de filme' }
            ],
            fields: [
                { label: 'Estilo/Propósito da Combinação', name: 'combineStylePurpose', type: 'text', placeholder: 'Ex: colagem artística, fusão de cenário' },
            ],
        },
        'custom-prompt': { name: 'Prompt Personalizado', icon: '✍️', description: 'Crie sua própria imagem com um prompt.',
            prompts: [
                { id: '1', base: '' },
                { id: '2', base: '' },
                { id: '3', base: '' }
            ],
            fields: [
                { label: 'Prompt', name: 'customPromptText', type: 'textarea', placeholder: 'Descreva a imagem que você deseja gerar...' },
            ],
        },
        'maquiagem': { name: 'Maquiagem', icon: '💄', description: 'Experimente diferentes looks de maquiagem.',
            prompts: [
                { id: '1', base: 'natural makeup look' },
                { id: '2', base: 'smokey eye makeup' },
                { id: '3', base: 'glamorous evening makeup' }
            ],
            fields: [
                { label: 'Estilo de Maquiagem', name: 'makeupStyle', type: 'select', options: ['Natural', 'Smokey Eye', 'Glamourosa', 'Gótica', 'E-girl', 'Editorial'] },
                { label: 'Cor do Batom', name: 'lipColor', type: 'text', placeholder: 'Ex: nude, vermelho, rosa vibrante' },
                { label: 'Cor da Sombra', name: 'eyeshadowColor', type: 'text', placeholder: 'Ex: tons terrosos, azul cintilante' },
                { label: 'Estilo de Sobrancelha', name: 'eyebrowStyle', type: 'select', options: ['Natural', 'Arqueada', 'Definida', 'Grossa'] },
                { label: 'Tom de Pele', name: 'skinTone', type: 'select', options: ['Claro', 'Médio', 'Escuro', 'Específico'] },
                { label: 'Base e Blush', name: 'foundationBlush', type: 'text', placeholder: 'Ex: base matte, blush pêssego' }
            ],
        },
    }), []);
    const [selectedTheme, setSelectedTheme] = useState(null);
    const [promptText, setPromptText] = useState('');
    const [isPromptLoading, setIsPromptLoading] = useState(false);

    const handleImageUpload = (event) => {
        const file = event.target.files[0];
        if (file) {
            const reader = new FileReader();
            reader.onload = (e) => {
                const base64 = e.target.result;
                setUploadedImage(base64);
            };
            reader.readAsDataURL(file);
        }
    };
    
    const handleImageUploadTwo = (event) => {
        const file = event.target.files[0];
        if (file) {
            const reader = new FileReader();
            reader.onload = (e) => {
                const base64 = e.target.result;
                setUploadedImageTwo(base64);
            };
            reader.readAsDataURL(file);
        }
    };
    
    const handleCameraCapture = (imageDataUrl) => {
        setUploadedImage(imageDataUrl);
        ctx.setIsCameraOpen(false);
    };

    const handleBack = () => {
        setGeneratedImages([]);
        setSelectedTheme(null);
        setPromptText('');
    };
    
    const handleStartOver = () => {
        setUploadedImage(null);
        setUploadedImageTwo(null);
        setGeneratedImages([]);
        setSelectedTheme(null);
        setPromptText('');
        setCustomizations({});
        ctx.setError(null);
    };

    const handleCustomizationChange = (e) => {
        const { name, value } = e.target;
        const newCustomizations = {
            ...customizations,
            [name]: value,
        };
        setCustomizations(newCustomizations);
    };
    
    const handleRatioSelect = (ratio) => {
        ctx.setDisplayAspectRatio(ratio);
    };

    const handleSuggestPrompt = async () => {
        if (!selectedTheme) {
            ctx.setError("Por favor, selecione um tema para sugerir um prompt.");
            return;
        }
    
        setIsPromptLoading(true);
        ctx.setError(null);
        
        try {
            const theme = themes[selectedTheme];
            let userQuery = `I want to generate an image with the theme: "${theme.name}". The customizations are: `;
    
            if (theme.fields) {
                const customizationDetails = theme.fields.map(field => {
                    const value = customizations[field.name] || (field.options ? field.options[0] : field.placeholder);
                    return `${field.label} is "${value}"`;
                }).join(', ');
                userQuery += customizationDetails;
            }
            
            const systemPrompt = `You are a creative AI image prompt generator. Your task is to generate a detailed, concise and effective text prompt based on the user's selected theme and customizations. The prompt should be in English. It should start with "Generate a photorealistic image of a person" and describe the scene in a natural, conversational tone. The prompt should be ready to be used with an image generation model.`;
            
            const payload = {
                contents: [{ parts: [{ text: userQuery }] }],
                systemInstruction: { parts: [{ text: systemPrompt }] },
            };
            
            const apiKey = ""; 
            const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-05-20:generateContent?key=${apiKey}`;
            const response = await fetch(apiUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            const result = await response.json();
            const generatedText = result.candidates?.[0]?.content?.parts?.[0]?.text;
            
            if (generatedText) {
                setPromptText(generatedText);
                ctx.setError(null);
            } else {
                ctx.setError("Falha ao sugerir prompt. Tente novamente.");
            }
        } catch (err) {
            console.error("Erro ao sugerir prompt:", err);
            ctx.setError("Falha ao sugerir prompt. Tente novamente.");
        } finally {
            setIsPromptLoading(false);
        }
    };

    const generateFileName = (prefix, suffix = '') => {
        const date = new Date().toISOString().slice(0, 10);
        const randomId = Math.random().toString(36).substring(2, 8);
        return `${prefix}_${date}_${randomId}${suffix}.png`;
    };
    
    const generatePhotos = async () => {
        if (!uploadedImage) {
            ctx.setError("Por favor, faça o upload de uma foto principal.");
            return;
        }
        if (selectedTheme === 'combine-images' && !uploadedImageTwo) {
            ctx.setError("Por favor, faça o upload da segunda imagem para combinar.");
            return;
        }
        if (!selectedTheme) {
            ctx.setError("Por favor, selecione um tema primeiro.");
            return;
        }
    
        ctx.setIsLoading(true);
        ctx.setError(null);
        ctx.setGeneratedImages([]); 
    
        const activeTemplate = themes[selectedTheme];
        
        let promptsForGeneration = [];
        if (selectedTheme === 'character-consistency') {
            const scenes = customizations['differentScenes'] ? customizations['differentScenes'].split(',').map(s => s.trim()) : ['a simple background'];
            promptsForGeneration = scenes.map(scene => ({ id: scene, base: `in a ${scene}` }));
        } else {
            promptsForGeneration = activeTemplate.prompts;
        }
    
        if (!promptsForGeneration || promptsForGeneration.length === 0) {
            ctx.setError("Houve um problema ao preparar as ideias criativas. Por favor, tente novamente.");
            ctx.setIsLoading(false);
            return;
        }
    
        ctx.setGeneratedImages(promptsForGeneration.map(p => ({ id: p.id, status: 'pending', imageUrl: null })));
        
        const generatedImagesPromises = promptsForGeneration.map(async (p, i) => {
            try {
                const modelInstruction = (selectedTheme === 'restaurar-fotos') ? p.base : (promptText || getModelInstruction(selectedTheme, p, customizations));
                const payloadParts = [{ text: modelInstruction }, { inlineData: { mimeType: "image/png", data: uploadedImage.split(',')[1] } }];
                if (uploadedImageTwo) {
                    payloadParts.push({ inlineData: { mimeType: "image/png", data: uploadedImageTwo.split(',')[1] } });
                }
                const payload = { contents: [{ parts: payloadParts }] };
                
                const imageUrl = await generateImageWithRetry(payload);
                return { id: p.id, status: 'success', imageUrl };
            } catch (err) {
                console.error(`Failed to generate image for ${p.id} after all retries:`, err);
                return { id: p.id, status: 'failed', imageUrl: null };
            }
        });
    
        const results = await Promise.all(generatedImagesPromises);
        ctx.setGeneratedImages(results);
        ctx.setIsLoading(false);
    };
    
    const downloadImage = (dataUrl, filename) => {
        const link = document.createElement('a');
        link.href = dataUrl;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    };
    
    const downloadCollage = async (aspectRatio) => {
        if (generatedImages.length < 3) {
            ctx.setError("Por favor, gere 3 imagens primeiro.");
            return;
        }
    
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
    
        const [targetW, targetH] = aspectRatio.split(':').map(Number);
        const imageWidth = 512;
        const imageHeight = Math.round(imageWidth * (targetH / targetW));
    
        const collageWidth = imageWidth * 3;
        const collageHeight = imageHeight;
    
        canvas.width = collageWidth;
        canvas.height = collageHeight;
        ctx.fillStyle = '#1E1E1E';
        ctx.fillRect(0, 0, collageWidth, collageHeight);
    
        let x = 0;
        for (const imgData of generatedImages) {
            const img = new Image();
            img.crossOrigin = "anonymous";
            await new Promise(resolve => {
                img.onload = () => resolve();
                img.src = imgData.imageUrl;
            });
            ctx.drawImage(img, x, 0, imageWidth, imageHeight);
            x += imageWidth;
        }
    
        const filename = generateFileName('collage', ctx.template);
        downloadImage(canvas.toDataURL('image/png'), filename);
    };
    
    const regenerateImageAtIndex = async (imageIndex) => {
        const imageToRegenerate = generatedImages[imageIndex];
        if (!imageToRegenerate) return;
    
        ctx.setGeneratedImages(prev => prev.map((img, index) => index === imageIndex ? { ...img, status: 'pending' } : img ));
        ctx.setError(null);
    
        const activeTemplate = themes[template];
        const prompt = activeTemplate.prompts[imageIndex];
        
        if (!prompt) {
            ctx.setError("Não foi possível encontrar o prompt para regenerar.");
            ctx.setGeneratedImages(prev => prev.map((img, index) => index === imageIndex ? { ...img, status: 'failed' } : img));
            return;
        }
    
        try {
            const modelInstruction = (template === 'restaurar-fotos') ? prompt.base : (promptText || getModelInstruction(selectedTheme, prompt, customizations));
            const payloadParts = [{ text: modelInstruction }, { inlineData: { mimeType: "image/png", data: uploadedImage.split(',')[1] } }];
            if (uploadedImageTwo) {
                 payloadParts.push({ inlineData: { mimeType: "image/png", data: uploadedImageTwo.split(',')[1] } });
            }
            const payload = { contents: [{ parts: payloadParts }] };
    
            const imageUrl = await generateImageWithRetry(payload);
            ctx.setGeneratedImages(prev => prev.map((img, index) => index === index ? { ...img, status: 'success', imageUrl } : img ));
        } catch (err) {
            console.error(`Regeneration failed for ${prompt.id}:`, err);
            ctx.setGeneratedImages(prev => prev.map((img, index) => index === index ? { ...img, status: 'failed' } : img ));
        }
    };
    
    const renderCustomizationPanel = () => {
        const theme = themes[selectedTheme];
        if (!theme || !theme.fields || theme.fields.length === 0) return null;
    
        return (
            <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} className="p-6 border border-gray-700 rounded-xl space-y-4 bg-gray-800/50">
                <h3 className='text-xl font-semibold text-white'>Personalizar Tema</h3>
                {theme.fields.map(field => (
                    <div key={field.name} className="space-y-1">
                        <label className="block text-sm font-medium text-gray-400">{field.label}</label>
                        {field.type === 'select' ? (
                            <select
                                name={field.name}
                                className="w-full p-2 rounded-lg bg-gray-700 text-gray-300"
                                onChange={handleCustomizationChange}
                                value={customizations[field.name] || field.options[0]}
                            >
                                {field.options.map(option => (
                                    <option key={option} value={option}>{option}</option>
                                ))}
                            </select>
                        ) : field.type === 'textarea' ? (
                            <textarea
                                name={field.name}
                                placeholder={field.placeholder}
                                rows="4"
                                className="w-full p-2 rounded-lg bg-gray-700 text-gray-300"
                                onChange={handleCustomizationChange}
                                value={customizations[field.name] || ''}
                            ></textarea>
                        ) : (
                            <input
                                type={field.type}
                                name={field.name}
                                placeholder={field.placeholder}
                                className="w-full p-2 rounded-lg bg-gray-700 text-gray-300"
                                onChange={handleCustomizationChange}
                                value={customizations[field.name] || ''}
                            />
                        )}
                    </div>
                ))}
                
                <div className="space-y-1">
                    <label className="block text-sm font-medium text-gray-400">Prompt de Geração</label>
                    <textarea
                        className="w-full p-2 rounded-lg bg-gray-700 text-gray-300"
                        placeholder="Clique em 'Sugerir Prompt' ou digite o seu..."
                        rows="6"
                        value={promptText}
                        onChange={(e) => setPromptText(e.target.value)}
                    ></textarea>
                </div>
                <button
                    className="button-secondary px-4 py-2 rounded-full text-sm font-bold w-full"
                    onClick={handleSuggestPrompt}
                    disabled={isPromptLoading}
                >
                    {isPromptLoading ? 'Gerando Prompt...' : 'Sugerir Prompt'}
                </button>
            </motion.div>
        );
    };

    const progress = generatedImages.length > 0 ? (generatedImages.filter(img => img.status !== 'pending').length / generatedImages.length) * 100 : 0;
    
    const showLoading = isLoading && progress < 100;

    return (
        <div className="min-h-screen p-4 bg-[#121212] text-[#E0E0E0] font-inter">
            <ErrorNotification message={error} onDismiss={() => ctx.setError(null)} />
            <div className="container mx-auto p-8 card flex flex-col lg:flex-row space-y-8 lg:space-y-0 lg:space-x-8">
                <div className="w-full lg:w-1/2 flex flex-col">
                    <h2 className="text-2xl font-bold mb-4">1. Sua Foto</h2>
                    {selectedTheme === 'combine-images' ? (
                        <div className="grid grid-cols-2 gap-4">
                            <div className="file-upload-box flex-grow p-4 flex flex-col items-center justify-center text-center w-full h-60">
                                {uploadedImage ? (
                                    <img src={uploadedImage} alt="Uploaded 1" className="w-full h-full object-contain rounded-lg" />
                                ) : (
                                    <div className="flex flex-col items-center">
                                        <p className="text-lg text-gray-400">Imagem 1</p>
                                        <input type="file" ref={fileInputRef} className="hidden" accept="image/*" onChange={(e) => handleImageUpload(e)} />
                                        <button onClick={() => fileInputRef.current.click()} className="flex items-center gap-2 px-4 py-2 mt-4 rounded-full bg-gray-700 hover:bg-gray-600">
                                            Fazer Upload
                                        </button>
                                    </div>
                                )}
                            </div>
                            <div className="file-upload-box flex-grow p-4 flex flex-col items-center justify-center text-center w-full h-60">
                                {uploadedImageTwo ? (
                                    <img src={uploadedImageTwo} alt="Uploaded 2" className="w-full h-full object-contain rounded-lg" />
                                ) : (
                                    <div className="flex flex-col items-center">
                                        <p className="text-lg text-gray-400">Imagem 2</p>
                                        <input type="file" ref={fileInputRefTwo} className="hidden" accept="image/*" onChange={(e) => handleImageUploadTwo(e)} />
                                        <button onClick={() => fileInputRefTwo.current.click()} className="flex items-center gap-2 px-4 py-2 mt-4 rounded-full bg-gray-700 hover:bg-gray-600">
                                            Fazer Upload
                                        </button>
                                    </div>
                                )}
                            </div>
                        </div>
                    ) : (
                        <div className="file-upload-box flex-grow p-8 flex flex-col items-center justify-center text-center w-full h-80">
                            {uploadedImage ? (
                                <img src={uploadedImage} alt="Uploaded" className="w-full h-full object-contain rounded-lg" />
                            ) : (
                                <>
                                    <svg xmlns="http://www.w3.org/2000/svg" className="h-16 w-16 text-gray-400 mb-4" viewBox="0 0 20 20" fill="currentColor">
                                        <path fillRule="evenodd" d="M4 3a2 2 0 00-2 2v10a2 2 0 002 2h12a2 2 0 002-2V5a2 2 0 00-2-2H4zm12 12H4l4.5-4.5 2.5 2.5 4-4V15z" clipRule="evenodd" />
                                    </svg>
                                    <p className="text-lg text-gray-400">Clique para carregar uma foto</p>
                                    <div className="mt-4 flex items-center gap-4">
                                        <input type="file" ref={fileInputRef} className="hidden" accept="image/*" onChange={(e) => handleImageUpload(e)} />
                                        <button onClick={() => fileInputRef.current.click()} className="flex items-center gap-2 px-4 py-2 rounded-full bg-gray-700 hover:bg-gray-600">
                                            <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                                                <path d="M5.5 12a1.5 1.5 0 100-3 1.5 1.5 0 000 3zM12.5 12a1.5 1.5 0 100-3 1.5 1.5 0 000 3zM15 8.75a2 2 0 100-4 2 2 0 000 4zM2 10a8 8 0 1116 0 8 8 0 01-16 0z" />
                                            </svg>
                                            Fazer Upload
                                        </button>
                                        <button onClick={() => ctx.setIsCameraOpen(true)} className="flex items-center gap-2 px-4 py-2 rounded-full bg-gray-700 hover:bg-gray-600">
                                            <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                                                <path d="M10 12a2 2 0 100-4 2 2 0 000 4z" />
                                                <path fillRule="evenodd" d="M.458 10C1.732 5.943 5.522 3 10 3s8.268 2.943 9.542 7c-1.274 4.057-5.064 7-9.542 7S1.732 14.057.458 10zM14 10a4 4 0 11-8 0 4 4 0 018 0z" clipRule="evenodd" />
                                            </svg>
                                            Usar Câmera
                                        </button>
                                    </div>
                                </>
                            )}
                        </div>
                    )}
                    {(uploadedImage || uploadedImageTwo) && (
                        <div className="mt-4 text-center">
                            <button onClick={handleStartOver} className="button-secondary px-4 py-2 rounded-full flex items-center gap-2 mx-auto">
                                <IconStartOver />
                                Começar de Novo
                            </button>
                        </div>
                    )}
                </div>
                <div className="w-full lg:w-1/2 flex flex-col">
                    {!selectedTheme && (
                        <>
                            <h2 className="text-2xl font-bold mb-4">2. Escolha um Tema</h2>
                            <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
                                {Object.keys(themes).map(key => (
                                    <TemplateCard key={key} id={key} name={themes[key].name} icon={themes[key].icon} description={themes[key].description} isSelected={selectedTheme === key} onSelect={setSelectedTheme} />
                                ))}
                            </div>
                        </>
                    )}
                    {selectedTheme && (
                        <>
                            <div className="flex justify-between items-center mb-6">
                                <h2 className="text-2xl font-bold text-white">2. Personalizar Tema</h2>
                                <Button onClick={handleBack}><IconBack />Voltar</Button>
                            </div>
                            {renderCustomizationPanel()}
                            <AspectRatioSection
                                selectedRatio={displayAspectRatio}
                                onRatioSelect={handleRatioSelect}
                            />
                            <button
                                className={`button-primary mt-8 px-8 py-4 rounded-full text-lg font-bold w-full ${isLoading ? 'opacity-70 cursor-not-allowed' : ''}`}
                                onClick={generatePhotos}
                                disabled={isLoading || (!uploadedImage && selectedTheme !== 'combine-images') || (selectedTheme === 'combine-images' && (!uploadedImage || !uploadedImageTwo))}
                            >
                                {showLoading ? (
                                    <div className="flex items-center justify-center">
                                        <div className="animate-spin inline-block w-6 h-6 border-[3px] border-current border-t-transparent text-white rounded-full" role="status">
                                            <span className="!absolute !-m-px !h-px !w-px !overflow-hidden !whitespace-nowrap !border-0 !p-0 ![clip:rect(0,0,0,0)]">Carregando...</span>
                                        </div>
                                        <span className="ml-2">Gerando Imagens...</span>
                                    </div>
                                ) : (
                                    'GERAR FOTOS'
                                )}
                            </button>
                        </>
                    )}
                </div>
            </div>
            {generatedImages.length > 0 && (
                <GallerySection
                    images={generatedImages}
                    onImageDownload={(url, filename) => downloadImage(url, filename)}
                    onCollageDownload={() => downloadCollage(displayAspectRatio)}
                    onRegenerate={regenerateImageAtIndex}
                    selectedAspectRatio={displayAspectRatio}
                />
            )}
            <CameraModal
                isOpen={ctx.isCameraOpen}
                onClose={() => ctx.setIsCameraOpen(false)}
                onCapture={handleCameraCapture}
            />
            <style>{`
                body {
                    font-family: 'Inter', sans-serif;
                    background-color: #121212;
                    color: #E0E0E0;
                }
                .container {
                    max-width: 1200px;
                }
                .card {
                    background-color: #1E1E1E;
                    border-radius: 1rem;
                    box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1);
                }
                .file-upload-box {
                    border: 2px dashed #424242;
                    background-color: #2D2D2D;
                    border-radius: 1rem;
                    transition: all 0.2s ease-in-out;
                }
                .file-upload-box:hover {
                    border-color: #A0A0A0;
                    background-color: #3A3A3A;
                }
                .theme-card {
                    background-color: #2D2D2D;
                    border: 2px solid transparent;
                    cursor: pointer;
                    transition: all 0.2s ease-in-out;
                }
                .theme-card.selected {
                    border-color: #4CAF50;
                    background-color: #3A3A3A;
                }
                .aspect-ratio-btn.selected {
                    background-color: #4CAF50;
                    color: #fff;
                }
                .button-primary {
                    background-color: #4CAF50;
                    transition: all 0.2s ease-in-out;
                }
                .button-primary:hover {
                    background-color: #45a049;
                }
                .button-secondary {
                    background-color: #3A3A3A;
                    color: #E0E0E0;
                }
                .button-secondary:hover {
                    background-color: #4CAF50;
                }
            `}</style>
        </div>
    );
};

const AspectRatioSection = ({ selectedRatio, onRatioSelect }) => {
    const ratios = ['1:1', '3:4', '4:3', '9:16', '16:9'];
    return (
        <div className="w-full mt-8">
            <h2 className="text-2xl font-bold mb-4">3. Escolha a Proporção</h2>
            <div className="flex flex-wrap gap-2">
                {ratios.map(ratio => (
                    <button
                        key={ratio}
                        className={`aspect-ratio-btn px-4 py-2 rounded-lg bg-gray-600 hover:bg-gray-700 ${selectedRatio === ratio ? 'selected' : ''}`}
                        onClick={() => onRatioSelect(ratio)}
                    >
                        {ratio}
                    </button>
                ))}
            </div>
        </div>
    );
};

const GallerySection = ({ images, onImageDownload, onCollageDownload, onRegenerate, selectedAspectRatio }) => {
    return (
        <div id="gallery" className="container mx-auto mt-8 p-8 card">
            <h2 className="text-2xl font-bold mb-4 text-center">Suas Imagens</h2>
            <div id="images-container" className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {images.map((img, index) => {
                    switch (img.status) {
                        case 'success':
                            return (
                                <PhotoDisplay
                                    key={index}
                                    era={img.id}
                                    imageUrl={img.imageUrl}
                                    onDownload={(url, era, ratio) => {
                                        const filename = `imagem-${era.toLowerCase().replace(/\s+/g, '-')}-${ratio.replace(':', 'x')}.png`;
                                        onImageDownload(url, filename);
                                    }}
                                    onRegenerate={() => onRegenerate(index)}
                                    aspectRatio={selectedAspectRatio}
                                    index={index}
                                />
                            );
                        case 'failed':
                            return (
                                <ErrorCard
                                    key={index}
                                    era={img.id}
                                    onRegenerate={() => onRegenerate(index)}
                                    aspectRatio={selectedAspectRatio}
                                />
                            );
                        default:
                            return <LoadingCard key={index} era={img.id} aspectRatio={selectedAspectRatio} />;
                    }
                })}
            </div>
            <div className="mt-8 flex flex-col md:flex-row gap-4 justify-center">
                <button
                    className="button-primary px-8 py-4 rounded-full text-lg font-bold"
                    onClick={() => onCollageDownload(selectedAspectRatio)}
                >
                    Baixar Colagem
                </button>
            </div>
        </div>
    );
};

export default App;
