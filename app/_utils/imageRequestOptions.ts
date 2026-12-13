import { userInfoStore } from 'app/_store/userStore'

export const randomSampler = (steps: number, isImg2Img: boolean) => {
  const loggedIn = userInfoStore.state.loggedIn

  const samplerArray = [
    'k_dpm_2_a',
    'k_dpm_2',
    'k_euler_a',
    'k_euler',
    'k_heun',
    'k_lms'
  ]

  // Temporarily hide options due to issues with Stable Horde backend.
  if (!isImg2Img) {
    //   samplerArray.push('DDIM')
    //   samplerArray.push('PLMS')
    samplerArray.push('k_dpm_fast')
    samplerArray.push('k_dpm_adaptive')
    samplerArray.push('k_dpmpp_2m')
    samplerArray.push('k_dpmpp_2s_a')
    samplerArray.push('k_dpmpp_sde')
  }

  if (loggedIn || steps <= 25) {
    return samplerArray[Math.floor(Math.random() * samplerArray.length)]
  } else if (!isImg2Img) {
    const limitedArray = [
      'k_euler_a',
      'k_euler',
      'k_dpm_fast',
      'k_dpm_adaptive',
      'k_dpmpp_2m'
    ]
    return limitedArray[Math.floor(Math.random() * limitedArray.length)]
  } else {
    const limitedArray = ['k_euler_a', 'k_euler']
    return limitedArray[Math.floor(Math.random() * limitedArray.length)]
  }
}

interface IPresetParams {
  prompt: string
  negative: string
  stylePreset: string
}

export const modifyPromptForStylePreset = ({
  prompt = '',
  negative = '',
  stylePreset = 'none'
}: IPresetParams) => {
  let stylePresetPrompt = ''
  let stylePresetNeg = ''

  // If it exists, split negative part off of whole prompt,
  // so it can be combined with preset negative prompt.
  let [initPrompt = '', splitNegative = ''] = prompt.split('###')

  // Combine negative split from prompt with actual negative string:
  splitNegative = splitNegative + ' ' + negative.trim()

  if (stylePreset !== 'none') {
    // Replace key in preset style text
    const regex = /{p}/i
    stylePresetPrompt = stylePresetPrompt.replace(regex, initPrompt.trim())
  } else {
    stylePresetPrompt = initPrompt
    stylePresetNeg = splitNegative.trim()
  }

  // Handle negative prompt
  if (stylePresetNeg && splitNegative.trim()) {
    let negRegex = /{np}/i
    stylePresetNeg = stylePresetNeg.replace(negRegex, splitNegative.trim())
    stylePresetPrompt = stylePresetPrompt + ' ### ' + stylePresetNeg
  } else if (stylePresetNeg && stylePresetNeg.indexOf('{np}') >= 0) {
    let negRegex = /{np}/i
    stylePresetNeg = stylePresetNeg.replace(negRegex, '')
    stylePresetPrompt = stylePresetPrompt + ' ### ' + stylePresetNeg
  } else if (stylePresetNeg && stylePresetNeg.indexOf('{np}') === -1) {
    stylePresetPrompt = stylePresetPrompt + ' ### ' + stylePresetNeg
  }

  return stylePresetPrompt
}
