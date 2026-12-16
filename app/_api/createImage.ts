import AppSettings from 'app/_data-models/AppSettings'
import ImageParamsForApi, {
  IArtBotImageDetails
} from 'app/_data-models/ImageParamsForApi'
import { GenerateResponse } from '_types'
import { generationRequest } from './generationRequest'
import { trackEvent } from './telemetry'

interface CreateImageResponse {
  acceptanceUnknown?: boolean
  statusCode?: number
  success: boolean
  jobId?: string
  status?: string
  message?: string
  kudos?: number
}

let isPending = false

export const unconfirmedSubmission =
  'AI Horde may have accepted this request. Retrying could cost extra kudos.'

// Malformed details are one reason to end up logging an error, so building
// the logged params must not throw again.
const paramsForErrorLog = (imageDetails: IArtBotImageDetails) => {
  try {
    return { ...new ImageParamsForApi(imageDetails, { hasError: true }) }
  } catch {
    return {}
  }
}

export const createImage = async (
  imageDetails: IArtBotImageDetails
): Promise<CreateImageResponse> => {
  const apikey = AppSettings.get('apiKey')?.trim() || '0000000000'

  if (!apikey) {
    return {
      success: false,
      status: 'MISSING_API_KEY',
      message: 'Incorrect API key'
    }
  }

  if (isPending) {
    return {
      success: false,
      status: 'WAITING_FOR_PENDING_JOB',
      message: 'Waiting for pending request to finish.'
    }
  }

  isPending = true
  let submitting = false

  try {
    const imageParams = new ImageParamsForApi(imageDetails)
    const body = JSON.stringify(imageParams)
    submitting = true
    const { status: statusCode, data } = await generationRequest('async', {
      method: 'POST',
      body,
      headers: { apikey }
    })
    const { id, message = '', kudos }: GenerateResponse = data

    if (imageDetails.dry_run && kudos) {
      return {
        success: true,
        kudos
      }
    }

    if (message.indexOf('unethical images') >= 0) {
      return {
        success: false,
        status: 'QUESTIONABLE_PROMPT_ERROR',
        message
      }
    }

    if (
      message === 'Only Trusted users are allowed to perform this operation'
    ) {
      trackEvent({
        event: 'ERROR',
        action: 'UNTRUSTED_IP',
        context: 'createImageApi',
        data: {
          imageParams: {
            ...new ImageParamsForApi(imageDetails, { hasError: true })
          }
        }
      })
      return {
        success: false,
        status: 'UNTRUSTED_IP',
        message:
          'Cannot send requests from an IP address behind a VPN or Private Relay. Please disable and try again.'
      }
    }

    if (statusCode === 400) {
      trackEvent({
        event: 'ERROR',
        action: 'INVALID_PARAMS',
        context: 'createImageApi',
        data: {
          imageParams: {
            ...new ImageParamsForApi(imageDetails, { hasError: true })
          },
          message,
          statusCode
        }
      })
      return {
        statusCode,
        success: false,
        status: 'INVALID_PARAMS',
        message
      }
    }

    if (statusCode === 401) {
      trackEvent({
        event: 'ERROR',
        action: 'INVALID_API_KEY',
        context: 'createImageApi',
        data: {
          imageParams: {
            ...new ImageParamsForApi(imageDetails, { hasError: true })
          },
          message,
          statusCode
        }
      })
      return {
        statusCode,
        success: false,
        status: 'INVALID_API_KEY',
        message
      }
    }

    if (statusCode === 403) {
      trackEvent({
        event: 'ERROR',
        action: 'FORBIDDEN_REQUEST',
        context: 'createImageApi',
        data: {
          imageParams: {
            ...new ImageParamsForApi(imageDetails, { hasError: true })
          },
          message,
          statusCode
        }
      })
      return {
        statusCode,
        success: false,
        status: 'FORBIDDEN_REQUEST',
        message
      }
    }

    if (statusCode === 429) {
      return {
        statusCode,
        success: false,
        status: 'MAX_REQUEST_LIMIT',
        message
      }
    }

    if (statusCode === 503) {
      return {
        statusCode,
        success: false,
        status: 'HORDE_OFFLINE',
        message
      }
    }

    if (!id) {
      const acceptanceUnknown = statusCode < 400 || statusCode >= 500
      return {
        statusCode,
        success: false,
        acceptanceUnknown,
        message: acceptanceUnknown ? unconfirmedSubmission : message,
        status: 'MISSING_JOB_ID'
      }
    }

    return {
      success: true,
      jobId: id
    }
  } catch (caught) {
    const err = caught as Error
    if (err.name === 'TimeoutError') {
      return {
        success: false,
        acceptanceUnknown: true,
        status: 'UNKNOWN_ERROR',
        message:
          'AI Horde may have accepted this request before it timed out. Retrying could cost extra kudos.'
      }
    }

    // Handles weird issue where Safari encodes API key using unicode text.
    if (
      err.name === 'TypeError' &&
      err.message.indexOf(`Header 'apikey' has invalid value`) >= 0
    ) {
      trackEvent({
        event: 'ERROR',
        action: 'API_KEY_ERROR',
        content: 'createImageApi'
      })
      return {
        success: false,
        status: 'API_KEY_ERROR',
        message:
          'Character encoding issue with apikey. Please go to settings page to clear and re-renter your API key.'
      }
    }

    trackEvent({
      event: 'UNKNOWN_ERROR',
      content: 'createImageApi',
      data: {
        imageParams: paramsForErrorLog(imageDetails),
        errMsg: err?.message || ''
      }
    })

    console.log(`--- createImage: Unknown Error ---`)
    console.log(err)

    return {
      success: false,
      status: 'UNKNOWN_ERROR',
      acceptanceUnknown: submitting,
      message: submitting
        ? unconfirmedSubmission
        : 'Unable to create image. Please try again soon.'
    }
  } finally {
    isPending = false
  }
}
